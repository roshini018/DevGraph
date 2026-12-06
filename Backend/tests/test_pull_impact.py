import asyncio
from contextlib import asynccontextmanager

import httpx
import pytest

import main
from app.pr_impact import ImpactSeed, incoming_dependencies, traverse
from tests.test_pull_requests import (  # reused GitHub route fixture
    BASE, HEAD, MERGE_BASE, REFS, REPO, ROOT, api, github_file, metadata,
)

REPO_ID = "owner/project"
SOURCE = "src/functions.py"
DELETED = "src/deprecated.py"
ADDED = "src/introduced.py"
FN = f"{REPO_ID}:{SOURCE}:function:calculate"
OLD = f"{REPO_ID}:{DELETED}:function:deprecated"
DIRECT = f"{REPO_ID}:src/service.py:function:service"
INDIRECT = f"{REPO_ID}:src/controller.py:function:controller"
CALLEE = f"{REPO_ID}:src/helper.py:function:helper"
SIBLING = f"{REPO_ID}:{SOURCE}:function:sibling"
FOREIGN = "other/project:src/foreign.py:function:foreign"
MODULE = f"{REPO_ID}:{DELETED}"
IMPORTER = f"{REPO_ID}:src/importer.py"


class Rows:
    def __init__(self, rows):
        self.rows = rows

    async def single(self):
        return self.rows[0] if self.rows else None

    async def __aiter__(self):
        for row in self.rows:
            yield row


class DependencyFixture:
    """A deterministic adjacency fixture exercising the same scoped query contract as Neo4j."""

    def __init__(self, commit=MERGE_BASE, generation="index-1", branch="main", exists=True):
        self.snapshot = {"branch": branch, "commit": commit, "generation": generation, "partial": False}
        self.exists = exists
        self.queries = []
        self.mapping = {SOURCE: ("calculate", FN), DELETED: ("deprecated", OLD)}
        self.links = [
            (DIRECT, FN, "CALLS", "Function"),
            (DIRECT, FN, "CALLS", "Function"),  # repeated call site
            (INDIRECT, DIRECT, "CALLS", "Function"),
            (FN, INDIRECT, "CALLS", "Function"),  # cycle
            (FN, CALLEE, "CALLS", "Function"),  # outgoing edge
            (DIRECT, OLD, "CALLS", "Function"),  # a second changed seed
            (SIBLING, FN, "DEFINES", "Function"),  # not a dependency
            (FOREIGN, FN, "CALLS", "Function"),  # wrong repository
            (IMPORTER, MODULE, "IMPORTS", "File"),
        ]

    @asynccontextmanager
    async def session(self, **kwargs):
        assert kwargs["default_access_mode"] == "READ"
        yield self

    async def run(self, query, **params):
        self.queries.append(query.text)
        assert params["repo_id"] == REPO_ID
        if "EXISTS" in query.text:
            return Rows([self.snapshot] if self.exists else [])
        if "revision_property" in params:
            return Rows([self.snapshot] if self.exists else [])
        if "symbols" in params:
            path = params["path"]
            if path not in self.mapping:
                return Rows([])
            name, node_id = self.mapping[path]
            return Rows([{
                "file_id": f"{REPO_ID}:{path}", "matches": [
                    {"index": requested["index"], "id": node_id}
                    for requested in params["symbols"] if requested["name"] == name
                ],
            }])

        assert "(dependent {repo_id: $repo_id})-[edge:CALLS|INHERITS|IMPORTS]->(target)" in query.text
        assert "(target {id: target_id, repo_id: $repo_id})" in query.text
        assert "DEFINES" not in query.text and "CONTAINS" not in query.text
        rows = []
        for target in params["targets"]:
            neighbors = {}
            for dep, dest, relation, kind in self.links:
                if (dest != target or not dep.startswith(REPO_ID + ":")
                        or relation not in ("CALLS", "INHERITS", "IMPORTS")):
                    continue
                path = dep.split(":")[1]
                neighbors[dep, relation] = {
                    "id": dep, "name": dep.split(":")[-1], "path": path,
                    "relationship": relation, "kind": [kind], "line": 7,
                }
            rows.append({"target_id": target, "incoming": list(neighbors.values())[:params["limit"]]})
        return Rows(rows)


def seed(id, node, change="modified", mapping="verified"):
    return ImpactSeed(id=id, name=id, graph_id=node, kind="function", path=SOURCE,
                      page=1, change=change, mapping=mapping)


def test_bfs_deduplicates_direct_transitive_paths_and_cycles():
    graph = DependencyFixture()
    seeds = [
        seed("modified", FN), seed("deleted", OLD, "deleted"),
        seed("new", CALLEE, "added", "new"), seed("candidate", SIBLING, mapping="candidate"),
    ]
    result, limited = asyncio.run(traverse(graph, REPO_ID, seeds, 4))
    assert not limited
    assert {item.node.id for item in result} == {DIRECT, INDIRECT}
    one, two = result
    assert (one.distance, two.distance) == (1, 2)
    assert {path.seed_id for path in two.paths} == {"modified", "deleted"}
    path = next(path for path in two.paths if path.seed_id == "deleted")
    assert [(edge.dependent.id, edge.target) for edge in path.edges] == [(DIRECT, OLD), (INDIRECT, DIRECT)]
    assert len(one.paths) == 2


def test_depth_limits_and_schema_specific_inheritance_and_imports():
    graph = DependencyFixture()
    base_class = f"{REPO_ID}:src/base.py:class:Base"
    subclass = f"{REPO_ID}:src/child.py:class:Child"
    graph.links.append((subclass, base_class, "INHERITS", "Class"))
    result, _ = asyncio.run(traverse(graph, REPO_ID, [
        seed("module", MODULE, "deleted"), seed("class", base_class), seed("changed", FN),
    ], 1))
    assert {item.node.id for item in result} == {DIRECT, IMPORTER, subclass}
    assert {item.paths[0].edges[0].relationship for item in result} == {"CALLS", "IMPORTS", "INHERITS"}


def test_per_target_neighbor_limit_reports_incomplete_coverage():
    graph = DependencyFixture()
    for index in range(35):
        graph.links.append((f"{REPO_ID}:src/{index}.py:function:caller{index}", FN, "CALLS", "Function"))
    edges, limited = asyncio.run(incoming_dependencies(graph, REPO_ID, [FN]))
    assert limited
    assert len(edges) == 24


def github_fixture(*, update_at_end=False, rate_limited=False):
    import base64
    details = 0
    files = [
        github_file(),
        github_file("removed", "@@ -1,2 +0,0 @@\n-def deprecated():\n-    return 1", 0, 2, filename=DELETED),
        github_file("added", "@@ -0,0 +1,2 @@\n+def introduced():\n+    return 3", 2, 0, filename=ADDED),
        github_file("modified", None, filename="asset.bin"),
    ]

    def handler(request):
        nonlocal details
        path = request.url.path
        if path == REPO:
            return httpx.Response(200, json={"full_name": REPO_ID, "private": False})
        if path == f"{REPO}/pulls/1":
            details += 1
            data = metadata(changed_files=len(files))
            if update_at_end and details >= 3:
                data["head"]["sha"] = "d" * 40
            return httpx.Response(200, json=data)
        if path.endswith("/pulls/1/files"):
            return httpx.Response(200, json=files)
        if path.endswith(f"/compare/{BASE}...{HEAD}"):
            return httpx.Response(200, json={"merge_base_commit": {"sha": MERGE_BASE}})
        if path.startswith(f"{REPO}/contents/"):
            filename = path.split("/contents/")[1]
            ref = request.url.params["ref"]
            assert ref in (MERGE_BASE, HEAD)
            if rate_limited and filename == ADDED:
                return httpx.Response(429, headers={"Retry-After": "31"})
            name = {SOURCE: "calculate", DELETED: "deprecated", ADDED: "introduced"}[filename]
            value = 1 if ref == MERGE_BASE else (3 if filename == ADDED else 2)
            content = f"def {name}():\n    return {value}\n".encode()
            return httpx.Response(200, json={"type": "file", "encoding": "base64",
                "size": len(content), "content": base64.b64encode(content).decode()})
        raise AssertionError(path)

    return handler


def test_impact_endpoint_aggregates_symbols_coverage_and_actual_dependency_paths(api, monkeypatch):
    client = api(github_fixture())
    graph = DependencyFixture()
    monkeypatch.setattr(main.app.state, "neo4j", graph)
    response = client.get(ROOT + "/1/impact", params=REFS)
    assert response.status_code == 200
    payload = response.json()
    assert payload["snapshot"]["status"] == "verified"
    assert payload["snapshot"]["reference"] == "merge_base"
    assert "generation" not in payload["snapshot"]
    assert payload["summary"] == {
        "changed_files": 4, "inspected_files": 4, "analyzed_files": 3, "changed_symbols": 3,
        "unmapped_symbols": 0, "direct_symbols": 1, "indirect_symbols": 1, "affected_files": 3,
    }
    assert payload["files"][3]["unsupported"]
    assert [seed["mapping"] for seed in payload["seeds"] if seed["change"] == "added"] == ["new"]
    assert "src/importer.py" in payload["affected_files"]
    assert payload["limitations"]


@pytest.mark.parametrize(("commit", "generation", "branch", "exists", "status", "reference"), [
    (None, None, "main", True, "legacy", None),
    (BASE, "index-1", "main", True, "incompatible", "base"),
    (HEAD, "index-1", "feature", True, "incompatible", "head"),
    (MERGE_BASE, "index-1", "other", True, "incompatible", "merge_base"),
    (MERGE_BASE, "index-1", "main", False, "not_indexed", None),
])
def test_unverified_graph_never_returns_impact_metrics(api, monkeypatch, commit, generation, branch, exists, status, reference):
    client = api(github_fixture())
    graph = DependencyFixture(commit, generation, branch, exists)
    monkeypatch.setattr(main.app.state, "neo4j", graph)
    response = client.get(ROOT + "/1/impact", params=REFS)
    assert response.status_code == 200
    data = response.json()
    assert data["snapshot"]["status"] == status
    assert data["snapshot"]["reference"] == reference
    assert data["summary"]["unmapped_symbols"] == 2
    assert data["summary"]["affected_files"] is None
    assert not data["affected"]
    assert not any("UNWIND $targets" in query for query in graph.queries)
    if status == "legacy":
        assert any(seed["mapping"] == "candidate" for seed in data["seeds"])


def test_partial_rate_limit_preserves_other_changed_files(api, monkeypatch):
    client = api(github_fixture(rate_limited=True))
    graph = DependencyFixture()
    monkeypatch.setattr(main.app.state, "neo4j", graph)
    graph.mapping.pop(SOURCE)
    response = client.get(ROOT + "/1/impact", params=REFS)
    assert response.status_code == 200
    data = response.json()
    assert data["summary"]["analyzed_files"] == 2
    assert data["summary"]["unmapped_symbols"] == 1
    assert any("rate limit" in reason for reason in data["limitations"])


def test_revision_updated_during_impact_returns_conflict(api):
    response = api(github_fixture(update_at_end=True)).get(ROOT + "/1/impact", params=REFS)
    assert response.status_code == 409


def test_impact_denies_unavailable_repo_before_graph_access(api, monkeypatch):
    graph = DependencyFixture()
    client = api(lambda _: httpx.Response(404))
    monkeypatch.setattr(main.app.state, "neo4j", graph)
    assert client.get(ROOT + "/1/impact", params=REFS).status_code == 404
    assert not graph.queries


@pytest.mark.parametrize("clear", [True, False])
def test_pinned_snapshot_is_only_published_for_replacement_index(monkeypatch, clear):
    from app import graph
    from app.models import FileParseResult

    writes = []

    async def constraints(*args):
        return []

    class WriteResult:
        async def consume(self):
            from types import SimpleNamespace
            return SimpleNamespace(counters=SimpleNamespace(nodes_created=0, nodes_deleted=0, relationships_created=0))

    class Transaction:
        async def run(self, query, params):
            writes.append((query, params))
            return WriteResult()

    class Session:
        async def execute_write(self, callback):
            assert not writes
            return await callback(Transaction())

    class Driver:
        @asynccontextmanager
        async def session(self, **kwargs):
            yield Session()

    monkeypatch.setattr(graph, "ensure_schema_constraints", constraints)
    summary = asyncio.run(graph.ingest_repository_graph(
        Driver(), {"repo_id": REPO_ID, "default_branch": "main", "indexed_commit_sha": BASE},
        [FileParseResult(path=SOURCE, language="Python", lines_count=2, size_bytes=12)],
        clear_existing=clear,
    ))
    assert "index_generation" in writes[0][0]
    assert any("MERGE (file:File" in query for query, _ in writes)
    if clear:
        assert writes[-1][1]["sha"] == BASE
        assert summary.indexed_branch == "main"
        assert summary.indexed_commit_sha == BASE
    else:
        assert all("sha" not in params for _, params in writes)
        assert summary.indexed_commit_sha is None


def test_graph_generation_changed_mid_analysis_discards_dependency_paths(api, monkeypatch):
    class ReindexedGraph(DependencyFixture):
        async def run(self, query, **params):
            result = await super().run(query, **params)
            if "UNWIND $targets" in query.text:
                self.snapshot = {**self.snapshot, "generation": "index-2"}
            return result

    client = api(github_fixture())
    monkeypatch.setattr(main.app.state, "neo4j", ReindexedGraph())
    response = client.get(ROOT + "/1/impact", params=REFS)
    assert response.status_code == 200
    data = response.json()
    assert data["snapshot"]["status"] == "unavailable"
    assert data["summary"]["affected_files"] is None
    assert data["summary"]["changed_symbols"] == 3
    assert not data["affected"]
    assert all(seed["graph_id"] is None for seed in data["seeds"])
