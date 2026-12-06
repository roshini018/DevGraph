"""Shared test fixtures for repository tests that isolate GitHub transport."""
import pytest
from fastapi import HTTPException

from app.repo_id import normalize_repo_id


@pytest.fixture
def grant_mock_repository_access(monkeypatch):
    import main

    async def access(repo_id, request):
        try:
            canonical = normalize_repo_id(repo_id)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        return canonical, {"full_name": canonical, "private": False, "permissions": {"admin": True}}, True

    monkeypatch.setattr(main, "_require_repository_access", access)
