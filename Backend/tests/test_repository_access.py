"""Authorization regressions for indexed data and cached private repositories."""
import time

import httpx
import pytest
from fastapi.testclient import TestClient

import main

PRIVATE = "example/private"
ROOT = "/api/repos/example%2Fprivate"


@pytest.fixture
def access_client(monkeypatch):
    original = httpx.AsyncClient

    def client_for(permission):
        def github(request):
            assert request.url.path == f"/repos/{PRIVATE}"
            if permission is None:
                return httpx.Response(404)
            if request.headers.get("Authorization") != "token user-token":
                return httpx.Response(404)
            return httpx.Response(200, json={
                "full_name": PRIVATE, "private": True, "default_branch": "main",
                "permissions": {"admin": permission},
            })

        monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: original(
            **kwargs, transport=httpx.MockTransport(github),
        ))
        monkeypatch.setitem(main._PUBLIC_REPOS, PRIVATE, {
            "repo_id": PRIVATE, "full_name": PRIVATE, "repo_name": "private",
            "owner": "example", "repo": "private", "private": True, "state": "ready",
        })
        monkeypatch.setitem(main._SESSIONS, "access-test", {
            "access_token": "user-token", "expires_at": time.time() + 60,
        })
        return TestClient(main.app)

    return client_for


@pytest.mark.parametrize("suffix", ["/graph", "/graph/stats", "/search?q=secret", "/files", "/status", "/tree", "/file?path=secret.py"])
def test_cached_private_repo_is_not_a_read_grant(access_client, suffix):
    client = access_client(None)
    assert client.get(ROOT + suffix).status_code == 404


def test_signed_in_non_member_cannot_use_private_index(access_client):
    client = access_client(None)
    client.cookies.set("devgraph_session", "access-test")
    response = client.post(ROOT + "/ask", json={"question": "What is inside?"})
    assert response.status_code == 404


def test_private_repo_member_can_read_but_cannot_delete(access_client):
    client = access_client(False)
    client.cookies.set("devgraph_session", "access-test")
    assert client.get(ROOT + "/status").status_code == 200
    assert client.delete(ROOT + "/graph").status_code == 403


def test_private_repo_is_not_listed_to_anonymous_users(access_client):
    client = access_client(None)
    assert all(item["full_name"] != PRIVATE for item in client.get("/api/repos").json())
