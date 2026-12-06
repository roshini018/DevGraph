"""Repository-scoped GitHub PR endpoints."""

from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response

from app.agent import _get_llm_config
from app.config import get_settings
from app.pr_analysis import FileAnalysis, analyze_file
from app.pr_impact import MAX_DEPTH, PullImpact, analyze_pull_impact
from app.pr_review import generate_review
from app.pr_review_models import ReviewRequest, ReviewResult
from app.pull_requests import FilePage, GitHubPullRequests, PullPage, PullRequest, SHA_PATTERN
from app.repo_id import normalize_repo_id

pull_router = APIRouter(prefix="/api/repos/{owner}/{repo}/pulls")


async def _github(owner: str, repo: str, request: Request, response: Response):
    from main import _get_github_headers, _get_session_from_request

    try:
        canonical = normalize_repo_id(f"{owner}/{repo}")
    except ValueError:
        raise HTTPException(400, "Expected a GitHub repository ID in owner/repo format.") from None
    session = _get_session_from_request(request)
    token = session["access_token"] if session else None
    response.headers["Cache-Control"] = "private, no-store"
    async with httpx.AsyncClient(
        base_url="https://api.github.com", headers=_get_github_headers(token),
        timeout=12.0, follow_redirects=False,
    ) as http:
        github = GitHubPullRequests(http, canonical, signed_in=bool(token))
        try:
            await github.authorize()
        except (ValueError, KeyError, TypeError, AttributeError):
            raise HTTPException(502, "GitHub returned invalid repository metadata.") from None
        yield github


GitHub = Annotated[GitHubPullRequests, Depends(_github)]
Number = Annotated[int, Path(ge=1, le=9_999_999_999)]
FilePageNumber = Annotated[int, Query(ge=1, le=200)]
Commit = Annotated[str, Query(pattern=SHA_PATTERN)]


@pull_router.get("", response_model=PullPage)
async def list_pulls(
    github: GitHub, status: Literal["all", "open", "closed", "merged"] = "all",
    q: Annotated[str, Query(max_length=120)] = "",
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    per_page: Annotated[int, Query(ge=1, le=12)] = 10,
):
    try:
        return await github.list(status, q, page, per_page)
    except (ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(502, "GitHub returned invalid pull request data.") from None


@pull_router.get("/{number:int}", response_model=PullRequest)
async def get_pull(number: Number, github: GitHub):
    try:
        return await github.detail(number)
    except (ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(502, "GitHub returned invalid pull request data.") from None


async def _checked_pull(number: int, github: GitHub, base_sha: str, head_sha: str) -> PullRequest:
    pr = await get_pull(number, github)
    if (pr.base.sha, pr.head.sha) != (base_sha, head_sha):
        raise HTTPException(409, "The pull request has new commits. Reload it and try again.")
    return pr


@pull_router.get("/{number:int}/files", response_model=FilePage)
async def get_pull_files(
    number: Number, github: GitHub, base_sha: Commit, head_sha: Commit, page: FilePageNumber = 1,
):
    pr = await _checked_pull(number, github, base_sha, head_sha)
    try:
        return await github.files(pr, page)
    except (ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(502, "GitHub returned invalid changed-file data.") from None


@pull_router.get("/{number:int}/analysis", response_model=FileAnalysis)
async def get_pull_analysis(
    number: Number, github: GitHub, request: Request, base_sha: Commit, head_sha: Commit,
    path: Annotated[str, Query(min_length=1, max_length=4096)], page: FilePageNumber = 1,
):
    pr = await _checked_pull(number, github, base_sha, head_sha)
    try:
        files = await github.files(pr, page)
        file = next((item for item in files.items if item.path == path), None)
        if file is None:
            raise HTTPException(404, "File not found on this pull request file page.")
        return await analyze_file(
            github, pr, file, getattr(request.app.state, "neo4j", None),
            get_settings().NEO4J_DATABASE,
        )
    except (KeyError, TypeError, AttributeError):
        raise HTTPException(502, "GitHub returned invalid comparison data.") from None


@pull_router.get("/{number:int}/impact", response_model=PullImpact)
async def get_pull_impact(
    number: Number, github: GitHub, request: Request, base_sha: Commit, head_sha: Commit,
    depth: Annotated[int, Query(ge=1, le=MAX_DEPTH)] = 2,
):
    pr = await _checked_pull(number, github, base_sha, head_sha)
    result = await analyze_pull_impact(
        github, pr, depth, getattr(request.app.state, "neo4j", None), get_settings().NEO4J_DATABASE,
    )
    current = await get_pull(number, github)
    if (current.base, current.head) != (pr.base, pr.head):
        raise HTTPException(409, "The pull request changed during impact analysis. Refresh the PR and try again.")
    return result


def _require_review_session(request: Request) -> dict:
    from main import _get_session_from_request

    session = _get_session_from_request(request)
    if not session or not session.get("access_token"):
        raise HTTPException(401, "Sign in with GitHub to generate an AI review.")
    return session


ReviewSession = Annotated[dict, Depends(_require_review_session)]
_ACTIVE_REVIEWS: set[str] = set()
_MAX_ACTIVE_REVIEWS = 4


@pull_router.post("/{number:int}/review", response_model=ReviewResult)
async def create_pull_review(
    number: Number, body: ReviewRequest, request: Request, session: ReviewSession, github: GitHub,
):
    if not github.signed_in:
        raise HTTPException(401, "Sign in with GitHub to generate an AI review.")
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "AI review requires an application/json request.")
    pr = await _checked_pull(number, github, body.base_sha, body.head_sha)
    config = _get_llm_config()
    if config is None:
        raise HTTPException(503, "No model provider is configured for AI review.")

    async def check_revision():
        current = await get_pull(number, github)
        if (pr.base, pr.head) != (current.base, current.head):
            raise HTTPException(409, "The pull request changed during the review. Refresh the PR and try again.")

    owner = str((session.get("user") or {}).get("id") or request.cookies.get("devgraph_session"))
    if owner in _ACTIVE_REVIEWS or len(_ACTIVE_REVIEWS) >= _MAX_ACTIVE_REVIEWS:
        raise HTTPException(429, "A review is already running or the review service is busy. Try again shortly.")
    _ACTIVE_REVIEWS.add(owner)
    try:
        return await generate_review(
            github, pr, getattr(request.app.state, "neo4j", None), get_settings(),
            config, session["access_token"], check_revision,
        )
    finally:
        _ACTIVE_REVIEWS.discard(owner)
