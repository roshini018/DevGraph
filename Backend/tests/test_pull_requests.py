import asyncio
import base64
import time
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from fastapi.testclient import TestClient

import main
from app.pr_analysis import detect_symbols, map_graph
from app.pull_requests import changed_file

ROOT = "/api/repos/Owner%2FProject/pulls"
REPO = "/repos/owner/project"
BASE, HEAD, MERGE_BASE = "a" * 40, "b" * 40, "c" * 40
REFS = {"base_sha": BASE, "head_sha": HEAD}
BEFORE = b"def calculate():\n    return 1\n"
AFTER = b"def calculate():\n    return 2\n"
PATCH = "@@ -1,2 +1,2 @@\n def calculate():\n-    return 1\n+    return 2"


def metadata(number=1, **overrides):
    return {
        "number": number, "title": "Update calculation", "body": "Changes the return value.",
        "user": {"login": "contributor"}, "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-02T00:00:00Z", "state": "open", "merged": False,
        "base": {"ref": "main", "sha": BASE}, "head": {"ref": "update", "sha": HEAD},
        "changed_files": 1, "additions": 1, "deletions": 1, **overrides,
    }


def github_file(status="modified", patch=PATCH, additions=1, deletions=1, **overrides):
    return {
        "filename": "src/functions.py", "status": status, "patch": patch,
        "additions": additions, "deletions": deletions, **overrides,
    }


@pytest.fixture
def api(monkeypatch):
    original = httpx.AsyncClient
    monkeypatch.setattr(main.app.state, "neo4j", None, raising=False)

    def client_for(handler):
        monkeypatch.setattr(
            httpx, "AsyncClient",
            lambda **kwargs: original(**kwargs, transport=httpx.MockTransport(handler)),
        )
        return TestClient(main.app)

    return client_for


def test_list_uses_github_pagination_and_hydrates_statistics(api):
    def github(request):
        if request.url.path == REPO:
            return httpx.Response(200, json={"full_name": "Owner/Project", "private": False})
        if request.url.path == f"{REPO}/pulls":
            page = request.url.params["page"]
            assert request.url.params["sort"] == "updated"
            if page == "1":
                return httpx.Response(200, json=[{"number": 1}], headers={
                    "Link": '<https://api.github.com/repos/owner/project/pulls?page=2>; rel="next"',
                })
            return httpx.Response(200, json=[{"number": 2}])
        if request.url.path.endswith("/2"):
            return httpx.Response(200, json=metadata(2, state="closed", merged=True))
        return httpx.Response(200, json=metadata())

    client = api(github)
    response = client.get(ROOT, params={"per_page": 1})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    first = response.json()
    assert first["has_next"] and first["items"][0]["additions"] == 1
    second = client.get(ROOT, params={"page": 2, "per_page": 1}).json()
    assert not second["has_next"]
    assert second["items"][0]["status"] == "merged"
    assert second["items"][0]["url"] == "https://github.com/owner/project/pull/2"


def test_search_remains_scoped_to_repository(api):
    def github(request):
        if request.url.path == REPO:
            return httpx.Response(200, json={"full_name": "owner/project", "private": False})
        if request.url.path == "/search/issues":
            assert 'repo:owner/project is:pr is:closed is:unmerged' in request.url.params["q"]
            assert 'repo:other/private' not in request.url.params["q"]
            return httpx.Response(200, json={
                "items": [
                    {"repository_url": "https://api.github.com/repos/other/private", "number": 9, "pull_request": {"url": "ignored"}},
                    {"repository_url": f"https://api.github.com{REPO}", "number": 1, "pull_request": {"url": "ignored"}},
                ],
                "incomplete_results": False, "total_count": 2,
            })
        assert request.url.path == f"{REPO}/pulls/1"
        return httpx.Response(200, json=metadata(state="closed"))

    response = api(github).get(ROOT, params={"status": "closed", "q": 'calculation" repo:other/private'})
    assert response.status_code == 200
    assert [item["number"] for item in response.json()["items"]] == [1]


@pytest.mark.parametrize("path", ["", "/1", "/1/files", "/1/analysis"])
def test_cached_private_repository_does_not_grant_access(api, monkeypatch, path):
    monkeypatch.setitem(main._PUBLIC_REPOS, "owner/project", {"owner": "Owner", "repo": "Project"})
    graph = MagicMock()
    monkeypatch.setattr(main.app.state, "neo4j", graph, raising=False)

    def github(request):
        assert request.url.path == REPO
        return httpx.Response(404)

    response = api(github).get(ROOT + path, params={**REFS, "path": "src/functions.py"})
    assert response.status_code == 404
    graph.session.assert_not_called()


def test_signed_in_user_uses_existing_session_for_private_access(api, monkeypatch):
    monkeypatch.setitem(main._SESSIONS, "test-session", {
        "access_token": "session-only-test-token", "expires_at": time.time() + 60,
    })

    def github(request):
        if request.headers.get("Authorization") != "token session-only-test-token":
            return httpx.Response(404)
        if request.url.path == REPO:
            return httpx.Response(200, json={"full_name": "owner/project", "private": True})
        assert request.url.path == f"{REPO}/pulls/1"
        return httpx.Response(200, json=metadata())

    client = api(github)
    client.cookies.set("devgraph_session", "test-session")
    response = client.get(ROOT + "/1")
    assert response.status_code == 200
    assert "session-only-test-token" not in response.text


@pytest.mark.parametrize(("upstream", "headers", "expected"), [
    (401, {}, 401), (403, {}, 403), (403, {"X-RateLimit-Remaining": "0"}, 429),
    (429, {"Retry-After": "60"}, 429), (500, {}, 502), (404, {}, 404),
])
def test_github_failures(api, upstream, headers, expected):
    def github(request):
        if request.url.path == REPO:
            return httpx.Response(200, json={"full_name": "owner/project", "private": False})
        return httpx.Response(upstream, headers=headers, text="upstream request details")

    response = api(github).get(ROOT + "/1")
    assert response.status_code == expected
    assert "upstream request details" not in response.text
    if "Retry-After" in headers:
        assert response.headers["retry-after"] == "60"


def test_network_failure(api):
    def github(request):
        raise httpx.ConnectError("upstream network error", request=request)

    response = api(github).get(ROOT)
    assert response.status_code == 502
    assert response.json() == {"detail": "Could not reach GitHub."}


def test_file_route_and_analysis_use_exact_diff_commits(api):
    def github(request):
        path = request.url.path
        if path == REPO:
            return httpx.Response(200, json={"full_name": "owner/project", "private": False})
        if path == f"{REPO}/pulls/1":
            return httpx.Response(200, json=metadata())
        if path == f"{REPO}/pulls/1/files":
            assert request.url.params["page"] == "1"
            return httpx.Response(200, json=[github_file()])
        if path == f"{REPO}/compare/{BASE}...{HEAD}":
            return httpx.Response(200, json={"merge_base_commit": {"sha": MERGE_BASE}})
        assert path == f"{REPO}/contents/src/functions.py"
        sha = request.url.params["ref"]
        assert sha in (MERGE_BASE, HEAD)
        source = BEFORE if sha == MERGE_BASE else AFTER
        return httpx.Response(200, json={
            "type": "file", "encoding": "base64", "content": base64.b64encode(source).decode(),
            "size": len(source),
        })

    client = api(github)
    files = client.get(ROOT + "/1/files", params=REFS)
    assert files.status_code == 200
    assert files.json()["items"][0]["patch_status"] == "available"
    response = client.get(ROOT + "/1/analysis", params={**REFS, "path": "src/functions.py"})
    assert response.status_code == 200
    analysis = response.json()
    assert analysis["status"] == "complete" and analysis["diff_base_sha"] == MERGE_BASE
    symbol, = analysis["symbols"]
    assert symbol["status"] == "modified"
    assert symbol["old"]["commit"] == MERGE_BASE
    assert symbol["new"]["commit"] == HEAD
    assert symbol["old"]["name"] == "calculate"


def test_file_snapshot_mismatch_returns_conflict(api):
    def github(request):
        if request.url.path == REPO:
            return httpx.Response(200, json={"full_name": "owner/project", "private": False})
        assert request.url.path == f"{REPO}/pulls/1"
        return httpx.Response(200, json=metadata())

    response = api(github).get(ROOT + "/1/files", params={**REFS, "head_sha": "d" * 40})
    assert response.status_code == 409


def test_diff_ranges_only_mark_added_and_removed_lines():
    file = changed_file(github_file(patch=PATCH + "\n\\ No newline at end of file"))
    hunk, = file.hunks
    assert (hunk.old.start, hunk.old.count, hunk.new.start, hunk.new.count) == (1, 2, 1, 2)
    assert [(line.kind, line.old_line, line.new_line) for line in hunk.lines] == [
        ("context", 1, 1), ("deletion", 2, None), ("addition", None, 2), ("note", None, None)
    ]


@pytest.mark.parametrize(("patch", "status"), [
    (None, "unavailable"), ("@@ -1,2 +1,2 @@\n def calculate():", "truncated"),
    (PATCH, "truncated"), ("x" * (128 * 1024 + 1), "too_large"),
])
def test_missing_and_truncated_patches(patch, status):
    file = changed_file(github_file(patch=patch, additions=2))
    assert file.patch_status == status
    if status in ("unavailable", "too_large"):
        assert not file.hunks


@pytest.mark.parametrize(("raw", "before", "after", "classification"), [
    (github_file(), BEFORE, AFTER, "modified"),
    (github_file("added", "@@ -0,0 +1,2 @@\n+def calculate():\n+    return 2", 2, 0), b"", AFTER, "added"),
    (github_file("removed", "@@ -1,2 +0,0 @@\n-def calculate():\n-    return 1", 0, 2), BEFORE, b"", "deleted"),
    (github_file("renamed", None, 0, 0, previous_filename="src/old.py"), BEFORE, BEFORE, "renamed"),
])
def test_symbol_detection_across_changed_file_types(raw, before, after, classification):
    changes, ambiguous = detect_symbols(changed_file(raw), before, after, MERGE_BASE, HEAD)
    symbol, = changes
    assert not ambiguous
    assert symbol.status == classification
    assert (symbol.old is None) == (classification == "added")
    assert (symbol.new is None) == (classification == "deleted")
    if classification == "renamed":
        assert symbol.old.path == "src/old.py"


def test_changed_class_and_method_exclude_context_only_function():
    before = b"class Calculator:\n    def read(self):\n        return 1\n\ndef untouched():\n    return 0\n"
    after = before.replace(b"return 1", b"return 2")
    file = changed_file(github_file(patch=(
        "@@ -2,5 +2,5 @@\n     def read(self):\n-        return 1\n+        return 2"
        "\n \n def untouched():\n     return 0"
    )))
    changes, _ = detect_symbols(file, before, after, MERGE_BASE, HEAD)
    assert [(item.new.name, item.new.kind) for item in changes] == [
        ("Calculator", "class"), ("read", "method"),
    ]


def test_mismatched_patch_is_rejected():
    with pytest.raises(ValueError, match="do not match"):
        detect_symbols(changed_file(github_file()), AFTER, AFTER, MERGE_BASE, HEAD)


@pytest.mark.parametrize(("branch", "commit", "status"), [
    ("main", None, "unknown_revision"), ("main", MERGE_BASE, "matched_revision"),
    ("main", BASE, "incompatible"), ("other", MERGE_BASE, "incompatible"),
])
def test_graph_lookup_uses_repository_scope_and_reports_snapshot(branch, commit, status):
    from app.pull_requests import PullRequest

    pr = PullRequest(**{
        **metadata(), "description": None, "author": "contributor", "status": "open",
        "merged_at": None, "url": "https://github.com/owner/project/pull/1",
    })
    file = changed_file(github_file())
    symbols, _ = detect_symbols(file, BEFORE, AFTER, MERGE_BASE, HEAD)
    driver = MagicMock()
    context = driver.session.return_value
    context.__aenter__.return_value.run = AsyncMock(side_effect=[
        MagicMock(single=AsyncMock(return_value={"branch": branch, "commit": commit, "generation": "index-1" if commit else None})),
        MagicMock(single=AsyncMock(return_value={
            "file_id": "owner/project:src/functions.py",
            "matches": [{"index": 0, "id": "owner/project:src/functions.py:function:calculate"}],
        })),
    ])
    result = asyncio.run(map_graph(driver, None, "owner/project", pr, file, MERGE_BASE, symbols))
    assert result.status == status
    driver.session.assert_called_once_with(database=None, default_access_mode="READ")
    calls = context.__aenter__.return_value.run.call_args_list
    for call in calls:
        assert call.kwargs["repo_id"] == "owner/project"
        assert '$repo_id' in call.args[0].text
    if status == "incompatible":
        assert len(calls) == 1 and symbols[0].graph_id is None
    else:
        query, = calls[1].args
        assert "File {repo_id: $repo_id, path: $path}" in query.text
        assert "node {repo_id: $repo_id, file_path: $path}" in query.text
        assert calls[1].kwargs["symbols"][0]["name"] == "calculate"
        assert symbols[0].graph_id == "owner/project:src/functions.py:function:calculate"


def test_declaration_rename_requires_same_body_in_same_edit_block():
    file = changed_file(github_file(
        patch="@@ -1,2 +1,2 @@\n-def calculate():\n+def compute():\n     return 1",
    ))
    changes, _ = detect_symbols(file, BEFORE, BEFORE.replace(b"calculate", b"compute"), MERGE_BASE, HEAD)
    symbol, = changes
    assert (symbol.status, symbol.old.name, symbol.new.name) == ("renamed", "calculate", "compute")

    rewritten = changed_file(github_file(
        patch="@@ -1,2 +1,2 @@\n-def calculate():\n-    return 1\n+def compute():\n+    return 2",
        additions=2, deletions=2,
    ))
    changes, _ = detect_symbols(rewritten, BEFORE, AFTER.replace(b"calculate", b"compute"), MERGE_BASE, HEAD)
    assert {symbol.status for symbol in changes} == {"added", "deleted"}


@pytest.mark.parametrize(("filename", "patch", "reason"), [
    ("src/functions.py", None, "complete GitHub patch"),
    ("src/functions.py", "@@ -1,2 +1,2 @@\n def calculate():", "complete GitHub patch"),
    ("assets/file.bin", None, "no supported Tree-sitter grammar"),
])
def test_unavailable_analysis_does_not_fetch_or_fabricate_source(api, filename, patch, reason):
    def github(request):
        if request.url.path == REPO:
            return httpx.Response(200, json={"full_name": "owner/project", "private": False})
        if request.url.path == f"{REPO}/pulls/1":
            return httpx.Response(200, json=metadata())
        assert request.url.path == f"{REPO}/pulls/1/files"
        return httpx.Response(200, json=[github_file(filename=filename, patch=patch)])

    response = api(github).get(ROOT + "/1/analysis", params={**REFS, "path": filename})
    assert response.status_code == 200
    assert response.json()["status"] == "skipped"
    assert response.json()["symbols"] == []
    assert reason in response.json()["message"]
