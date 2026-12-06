"""Regression tests for canonical 'owner/repo' repository ID handling and strict isolation."""

import asyncio
import json

import httpx
import pytest
from starlette.testclient import TestClient

import app.bm25_index as bm25_mod
from app.bm25_index import build_bm25_index, clear_bm25_index, search_bm25
from app.config import Settings, get_settings
from app.graph import clear_repository_graph, get_candidate_repo_ids, ingest_repository_graph
from app.models import CodeChunk, FileParseResult
from app.repo_id import normalize_repo_id
from app.vector_store import delete_repo_chunks, search_chunks, upsert_chunks
import main as main_mod
from main import _PUBLIC_REPOS, _SESSIONS, app

client = TestClient(app, raise_server_exceptions=False)


@pytest.fixture(autouse=True)
def isolated_state(monkeypatch, tmp_path, grant_mock_repository_access):
    """Isolate settings, BM25 disk cache, and repo registry away from real disk/cloud."""
    monkeypatch.setattr(Settings, "model_config", {**Settings.model_config, "env_file": None})
    monkeypatch.setenv("NEO4J_URI", "bolt://localhost:7687")
    monkeypatch.setenv("NEO4J_USERNAME", "neo4j")
    monkeypatch.setenv("NEO4J_PASSWORD", "test-password")
    monkeypatch.setenv("QDRANT_URL", "http://localhost:6333")
    monkeypatch.setenv("QDRANT_API_KEY", "test-api-key")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    monkeypatch.setattr(main_mod, "_DATA_DIR", tmp_path)
    monkeypatch.setattr(main_mod, "_REPOS_FILE", tmp_path / "repos.json")
    monkeypatch.setattr(bm25_mod, "DATA_DIR", tmp_path)

    get_settings.cache_clear()
    _PUBLIC_REPOS.clear()
    _SESSIONS.clear()
    bm25_mod._BM25_REGISTRY.clear()
    yield
    get_settings.cache_clear()
    _PUBLIC_REPOS.clear()
    _SESSIONS.clear()
    bm25_mod._BM25_REGISTRY.clear()


def _make_chunk(repo_id: str, file_path: str, symbol: str, content: str) -> CodeChunk:
    return CodeChunk(
        chunk_id=f"chk_{repo_id.replace('/', '_')}_{symbol}",
        repo_id=repo_id,
        file_path=file_path,
        language="Python",
        kind="function",
        symbol_name=symbol,
        start_line=1,
        end_line=3,
        content=content,
        token_count=10,
    )


class _FakeQdrantClient:
    """In-memory mock of AsyncQdrantClient capturing filters and payloads."""

    def __init__(self):
        self.points: dict[str, dict] = {}
        self.last_search_filter = None
        self.last_delete_filter = None

    async def get_collections(self):
        class _Col:
            name = "devgraph_chunks"

        class _Resp:
            collections = [_Col()]

        return _Resp()

    async def upsert(self, collection_name: str, points: list):
        for pt in points:
            self.points[str(pt.id)] = {"vector": pt.vector, "payload": dict(pt.payload)}

    async def query_points(self, collection_name: str, query, query_filter, limit: int, with_payload: bool):
        self.last_search_filter = query_filter
        repo_val = query_filter.must[0].match.value

        class _ScoredPoint:
            def __init__(self, pid, payload):
                self.id = pid
                self.score = 0.95
                self.payload = payload

        class _Res:
            def __init__(self, pts):
                self.points = pts

        matched = [
            _ScoredPoint(pid, data["payload"])
            for pid, data in self.points.items()
            if data["payload"].get("repo_id") == repo_val
        ][:limit]
        return _Res(matched)

    async def delete(self, collection_name: str, points_selector):
        self.last_delete_filter = points_selector
        repo_val = points_selector.must[0].match.value
        to_del = [
            pid for pid, data in self.points.items() if data["payload"].get("repo_id") == repo_val
        ]
        for pid in to_del:
            del self.points[pid]


class _FakeNode(dict):
    """Dict mimicking neo4j.graph.Node with element_id attribute."""

    def __init__(self, element_id: str, **kwargs):
        super().__init__(**kwargs)
        self.element_id = element_id


class _FakeNeo4jDriver:
    """In-memory mock of AsyncDriver tracking stored repo_ids and executed queries."""

    def __init__(self):
        self.queries: list[tuple[str, dict]] = []
        self.nodes: list[dict] = []

    def session(self, **kwargs):
        driver = self

        class _Summary:
            class _Counters:
                nodes_created = 1
                relationships_created = 0
                nodes_deleted = 0

            counters = _Counters()

        class _Result:
            def __init__(self, rows=None, deleted=0):
                self._rows = rows or []
                self._idx = 0
                self._summary = _Summary()
                self._summary.counters.nodes_deleted = deleted

            async def consume(self):
                return self._summary

            async def single(self):
                return self._rows[0] if self._rows else None

            def __aiter__(self):
                return self

            async def __anext__(self):
                if self._idx >= len(self._rows):
                    raise StopAsyncIteration
                item = self._rows[self._idx]
                self._idx += 1
                return item

        class _Session:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                pass

            async def execute_write(self, callback):
                return await callback(self)

            async def run(self, query: str, params=None):
                params = params or {}
                driver.queries.append((query, params))

                if "MERGE (r:Repository" in query:
                    driver.nodes.append({"label": "Repository", "repo_id": params["repo_id"]})
                    return _Result()
                if "UNWIND $files AS f" in query:
                    for f in params.get("files", []):
                        driver.nodes.append({"label": "File", "repo_id": f["repo_id"], "path": f["path"]})
                    return _Result()
                if "DETACH DELETE" in query:
                    target_ids = set(params.get("repo_ids", []))
                    before = len(driver.nodes)
                    driver.nodes = [n for n in driver.nodes if n["repo_id"] not in target_ids]
                    return _Result(deleted=before - len(driver.nodes))
                if "MATCH (n)" in query and "toLower(n.name) CONTAINS $q" in query:
                    target_ids = set(params.get("repo_ids", []))
                    q = params.get("q", "")
                    rows = []
                    for n in driver.nodes:
                        if n.get("label") == "File" and n["repo_id"] in target_ids and q in n["path"].lower():
                            nid = f"{n['repo_id']}:{n['path']}"
                            rows.append({
                                "n": _FakeNode(nid, id=nid, path=n["path"], name=n["path"]),
                                "labels": ["File"],
                            })
                    return _Result(rows=rows)
                if "MATCH (n)" in query and "RETURN labels(n) AS lbl" in query:
                    target_ids = set(params.get("repo_ids", []))
                    cnt = sum(1 for n in driver.nodes if n.get("label") == "File" and n["repo_id"] in target_ids)
                    rows = [{"lbl": ["File"], "cnt": cnt}] if cnt else []
                    return _Result(rows=rows)
                return _Result()

        return _Session()


# ---------------------------------------------------------------------------
# 1. Core Normalization Rules
# ---------------------------------------------------------------------------


def test_owner_repo_mixed_case_normalizes_to_lowercase():
    assert normalize_repo_id("Owner/Repo") == "owner/repo"
    assert normalize_repo_id("  Owner/My-Repo  ") == "owner/my-repo"
    assert normalize_repo_id("Owner%2FRepo") == "owner/repo"


def test_owner_repo_lowercase_remains_unchanged():
    assert normalize_repo_id("owner/repo") == "owner/repo"
    assert normalize_repo_id("pallets/flask") == "pallets/flask"


def test_candidate_repo_ids_never_include_bare_or_hyphenated_variants():
    assert get_candidate_repo_ids("Alice/App") == ["alice/app"]
    assert get_candidate_repo_ids("Bob/App") == ["bob/app"]


# ---------------------------------------------------------------------------
# 2. Public Registration vs Authenticated Connection Consistency
# ---------------------------------------------------------------------------


def test_public_registration_and_authenticated_connection_produce_same_canonical_id(monkeypatch):
    class _MockResp:
        def __init__(self, status_code: int, payload: dict):
            self.status_code = status_code
            self._payload = payload

        def json(self):
            return self._payload

    class _MockHttp:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def get(self, url, **kwargs):
            return _MockResp(
                200,
                {
                    "name": "MyRepo",
                    "full_name": "Alice/MyRepo",
                    "owner": {"login": "Alice"},
                    "private": False,
                    "default_branch": "main",
                    "language": "Python",
                },
            )

    monkeypatch.setattr(httpx, "AsyncClient", _MockHttp)
    monkeypatch.setattr(app.state, "neo4j", None, raising=False)

    # 1) Public registration
    pub_resp = client.post("/api/repos/public", json={"url": "https://github.com/Alice/MyRepo"})
    assert pub_resp.status_code == 200
    pub_id = pub_resp.json()["repo_id"]
    assert pub_id == "alice/myrepo"

    # 2) Authenticated connection
    _SESSIONS["sess-1"] = {
        "session_id": "sess-1",
        "access_token": "tok_test",
        "user": {"id": "1", "username": "Alice", "name": "Alice", "avatar_url": ""},
        "created_at": 1.0,
        "expires_at": 9999999999.0,
    }
    client.cookies.set("devgraph_session", "sess-1")
    try:
        conn_resp = client.post("/api/repos/connect", json={"repo_id": "Alice/MyRepo"})
        assert conn_resp.status_code == 200
        conn_data = conn_resp.json()
        assert conn_data["id"] == pub_id == "alice/myrepo"
        assert conn_data["repo_id"] == pub_id == "alice/myrepo"
    finally:
        client.cookies.clear()


# ---------------------------------------------------------------------------
# 3. Qdrant Canonical Filter & Isolation
# ---------------------------------------------------------------------------


def test_qdrant_upsert_search_and_delete_use_canonical_id():
    qdrant = _FakeQdrantClient()
    alice_chunk = _make_chunk("Alice/App", "alice_mod.py", "alice_fn", "def alice_fn(): return 'alice_token'")
    bob_chunk = _make_chunk("Bob/App", "bob_mod.py", "bob_fn", "def bob_fn(): return 'bob_token'")

    async def _run():
        await upsert_chunks(qdrant, "Alice/App", [alice_chunk])
        await upsert_chunks(qdrant, "Bob/App", [bob_chunk])

        # Stored payloads must have canonical lowercase repo_id
        payloads = [v["payload"]["repo_id"] for v in qdrant.points.values()]
        assert sorted(payloads) == ["alice/app", "bob/app"]

        # Searching with different casing uses canonical filter and isolates alice vs bob
        alice_hits = await search_chunks(qdrant, "ALICE/APP", "alice_fn", limit=5)
        assert qdrant.last_search_filter.must[0].match.value == "alice/app"
        assert len(alice_hits) == 1
        assert alice_hits[0]["file_path"] == "alice_mod.py"

        bob_hits = await search_chunks(qdrant, "bob/App", "bob_fn", limit=5)
        assert qdrant.last_search_filter.must[0].match.value == "bob/app"
        assert len(bob_hits) == 1
        assert bob_hits[0]["file_path"] == "bob_mod.py"

        # Deleting Alice/App does NOT affect Bob/App
        await delete_repo_chunks(qdrant, "Alice/App")
        assert qdrant.last_delete_filter.must[0].match.value == "alice/app"
        assert await search_chunks(qdrant, "alice/app", "alice_fn", limit=5) == []
        remaining = await search_chunks(qdrant, "bob/app", "bob_fn", limit=5)
        assert len(remaining) == 1
        assert remaining[0]["file_path"] == "bob_mod.py"

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# 4. BM25 Canonical ID, Case-Insensitive Search, Disk Cache, and Isolation
# ---------------------------------------------------------------------------


def test_bm25_indexing_search_casing_and_isolation(tmp_path):
    alice_chunk = _make_chunk("Alice/App", "billing.py", "charge_card", "def charge_card(): return 'alicesecrettoken'")
    bob_chunk = _make_chunk("Bob/App", "billing.py", "charge_card", "def charge_card(): return 'bobsecrettoken'")

    build_bm25_index("Alice/App", [alice_chunk])
    build_bm25_index("Bob/App", [bob_chunk])

    # Persisted files exist separately and store canonical repo_id
    alice_cache = tmp_path / "bm25_alice_app.json"
    bob_cache = tmp_path / "bm25_bob_app.json"
    assert alice_cache.exists()
    assert bob_cache.exists()
    assert json.loads(alice_cache.read_text())[0]["repo_id"] == "alice/app"
    assert json.loads(bob_cache.read_text())[0]["repo_id"] == "bob/app"

    # Searching with different casing resolves the same repository and stays isolated
    res_upper = search_bm25("ALICE/APP", "alicesecrettoken", limit=5)
    assert len(res_upper) == 1
    assert res_upper[0]["repo_id"] == "alice/app"
    assert "alicesecrettoken" in res_upper[0]["content"]

    assert search_bm25("bob/app", "alicesecrettoken", limit=5) == []
    res_bob = search_bm25("Bob/App", "bobsecrettoken", limit=5)
    assert len(res_bob) == 1
    assert res_bob[0]["repo_id"] == "bob/app"

    # Clear memory cache and verify disk restoration works with mixed casing
    bm25_mod._BM25_REGISTRY.clear()
    res_restored = search_bm25("Alice/App", "charge_card", limit=5)
    assert len(res_restored) == 1
    assert "alicesecrettoken" in res_restored[0]["content"]

    # Deleting Alice/App does not affect Bob/App
    clear_bm25_index("Alice/App")
    assert not alice_cache.exists()
    assert search_bm25("alice/app", "charge_card", limit=5) == []
    assert bob_cache.exists()
    assert len(search_bm25("bob/app", "bobsecrettoken", limit=5)) == 1


# ---------------------------------------------------------------------------
# 5. End-to-End API Isolation Across Graph, Search, Ask, and Delete
# ---------------------------------------------------------------------------


def test_alice_bob_isolation_across_search_ask_and_delete(monkeypatch):
    fake_neo4j = _FakeNeo4jDriver()
    fake_qdrant = _FakeQdrantClient()
    monkeypatch.setattr(app.state, "neo4j", fake_neo4j, raising=False)
    monkeypatch.setattr(app.state, "qdrant", fake_qdrant, raising=False)

    async def _seed():
        await ingest_repository_graph(
            driver=fake_neo4j,
            repo_info={"repo_id": "Alice/App", "repo_name": "App", "owner": "Alice", "full_name": "Alice/App"},
            parsed_files=[FileParseResult(path="alice_only.py", language="Python", lines_count=3, size_bytes=30)],
            clear_existing=True,
        )
        await ingest_repository_graph(
            driver=fake_neo4j,
            repo_info={"repo_id": "Bob/App", "repo_name": "App", "owner": "Bob", "full_name": "Bob/App"},
            parsed_files=[FileParseResult(path="bob_only.py", language="Python", lines_count=3, size_bytes=30)],
            clear_existing=True,
        )
        alice_chk = _make_chunk("Alice/App", "alice_only.py", "alice_fn", "def alice_fn(): return 'alice_marker'")
        bob_chk = _make_chunk("Bob/App", "bob_only.py", "bob_fn", "def bob_fn(): return 'bob_marker'")
        await upsert_chunks(fake_qdrant, "Alice/App", [alice_chk])
        await upsert_chunks(fake_qdrant, "Bob/App", [bob_chk])
        build_bm25_index("Alice/App", [alice_chk])
        build_bm25_index("Bob/App", [bob_chk])

    asyncio.run(_seed())

    # Search alice/app with mixed casing
    s_alice = client.get("/api/repos/Alice/App/search?q=alice")
    assert s_alice.status_code == 200
    alice_paths = {m["file_path"] for m in s_alice.json()["matches"]}
    assert "alice_only.py" in alice_paths
    assert "bob_only.py" not in alice_paths

    # Ask bob/app with mixed casing
    a_bob = client.post("/api/repos/BOB/APP/ask", json={"question": "bob_marker"})
    assert a_bob.status_code == 200
    assert "bob_only.py" in a_bob.json()["answer"]
    assert "alice_only.py" not in a_bob.json()["answer"]

    # Delete Alice/App
    del_resp = client.delete("/api/repos/Alice/App/graph")
    assert del_resp.status_code == 200
    assert del_resp.json()["repo_id"] == "alice/app"

    # Alice is gone, Bob remains intact across Neo4j, Qdrant, and BM25
    stats_alice = client.get("/api/repos/alice/app/graph/stats")
    stats_bob = client.get("/api/repos/bob/app/graph/stats")
    assert stats_alice.status_code == 200 and stats_alice.json()["files_count"] == 0
    assert stats_bob.status_code == 200 and stats_bob.json()["files_count"] == 1

    s_bob = client.get("/api/repos/Bob/App/search?q=bob")
    assert s_bob.status_code == 200
    assert any(m["file_path"] == "bob_only.py" for m in s_bob.json()["matches"])


def test_graph_impact_connection_and_files_routes_pass_canonical_repo_id(monkeypatch):
    fake_neo4j = _FakeNeo4jDriver()
    monkeypatch.setattr(app.state, "neo4j", fake_neo4j, raising=False)

    assert client.post("/api/repos/Alice/App/impact", json={"targets": ["fn"], "depth": 2}).status_code == 200
    assert client.get("/api/repos/Alice/App/graph").status_code == 200
    assert client.get("/api/repos/Alice/App/files").status_code == 200
    assert client.get("/api/repos/Alice/App/connection?source=a&target=b").status_code == 200

    # Every Neo4j query executed across all four routes must scope strictly to ["alice/app"]
    assert len(fake_neo4j.queries) > 0
    for _query, params in fake_neo4j.queries:
        assert params.get("repo_ids") == ["alice/app"]


# ---------------------------------------------------------------------------
# 6. Rejection of Invalid and Ambiguous Identifiers
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_id",
    [
        "",
        "   ",
        "app",
        "alice-app",
        "pallets-flask",
        "alice__app",
        "/app",
        "alice/",
        "alice/app/extra",
        "../app",
        "alice/..",
        "login/app",
        "settings/repo",
        "alice/app?x=1",
        "alice/app#frag",
        "user@alice/app",
        "https://github.com/alice/app",
    ],
)
def test_normalize_repo_id_rejects_invalid_and_ambiguous_ids(bad_id):
    with pytest.raises(ValueError):
        normalize_repo_id(bad_id)


@pytest.mark.parametrize(
    "bad_id",
    [
        "app",
        "alice-app",
        "alice__app",
        "login/app",
        "alice/app/extra",
    ],
)
def test_api_endpoints_safely_reject_invalid_and_ambiguous_repo_ids(bad_id, monkeypatch):
    fake_neo4j = _FakeNeo4jDriver()
    fake_qdrant = _FakeQdrantClient()
    monkeypatch.setattr(app.state, "neo4j", fake_neo4j, raising=False)
    monkeypatch.setattr(app.state, "qdrant", fake_qdrant, raising=False)

    assert client.get(f"/api/repos/{bad_id}/graph/stats").status_code == 400
    assert client.get(f"/api/repos/{bad_id}/graph").status_code == 400
    assert client.delete(f"/api/repos/{bad_id}/graph").status_code == 400
    assert client.get(f"/api/repos/{bad_id}/search?q=test").status_code == 400
    assert client.post(f"/api/repos/{bad_id}/ask", json={"question": "test"}).status_code == 400
    assert client.post(f"/api/repos/{bad_id}/impact", json={"targets": ["fn"], "depth": 2}).status_code == 400
    assert client.get(f"/api/repos/{bad_id}/status").status_code == 400
    assert client.get(f"/api/repos/{bad_id}/tree").status_code == 400

    # Confirm no destructive or DB operations ran
    assert fake_neo4j.queries == []
