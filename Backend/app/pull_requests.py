"""Read-only GitHub pull request retrieval and unified diff processing."""

import asyncio
import base64
import binascii
import re
from datetime import datetime
from typing import Literal
from urllib.parse import quote

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, Field

from app.repo_id import normalize_repo_id

PullStatus = Literal["open", "closed", "merged"]
SHA_PATTERN = r"^[0-9a-f]{40}$"
MAX_PATCH_BYTES = 128 * 1024
MAX_PATCH_LINES = 2500
FILES_PER_PAGE = 15
GITHUB_FILE_LIMIT = 3000


class Revision(BaseModel):
    ref: str
    sha: str = Field(pattern=SHA_PATTERN)


class PullRequest(BaseModel):
    number: int
    title: str
    description: str | None
    author: str | None
    created_at: datetime
    updated_at: datetime
    status: PullStatus
    merged_at: datetime | None
    base: Revision
    head: Revision
    changed_files: int
    additions: int
    deletions: int
    url: str


class PullPage(BaseModel):
    items: list[PullRequest]
    page: int
    has_next: bool
    limited: bool = False


class LineRange(BaseModel):
    start: int
    count: int


class DiffLine(BaseModel):
    kind: Literal["context", "addition", "deletion", "note"]
    text: str
    old_line: int | None = None
    new_line: int | None = None


class DiffHunk(BaseModel):
    header: str
    old: LineRange
    new: LineRange
    lines: list[DiffLine] = Field(default_factory=list)


class ChangedFile(BaseModel):
    path: str
    previous_path: str | None
    status: Literal["added", "modified", "deleted", "renamed", "unsupported"]
    github_status: str
    additions: int
    deletions: int
    patch_status: Literal["available", "unavailable", "truncated", "too_large"]
    hunks: list[DiffHunk]


class FilePage(BaseModel):
    items: list[ChangedFile]
    page: int
    has_next: bool
    limited: bool
    base_sha: str
    head_sha: str


_HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
_NEXT_LINK = re.compile(r'(?:^|,)\s*<[^>]+>;\s*rel="next"')


def parse_patch(patch: str) -> tuple[list[DiffHunk], bool]:
    """Return only lines supplied by GitHub, plus hunk structural completeness."""
    hunks: list[DiffHunk] = []
    hunk = None
    old = new = 0
    complete = True
    for line in patch.removesuffix("\n").split("\n"):
        if match := _HUNK.match(line):
            if hunk and (old, new) != (hunk.old.start + hunk.old.count, hunk.new.start + hunk.new.count):
                complete = False
            old, old_count, new, new_count = match.groups()
            old, new = int(old), int(new)
            hunk = DiffHunk(
                header=line,
                old=LineRange(start=old, count=int(old_count or "1")),
                new=LineRange(start=new, count=int(new_count or "1")),
            )
            hunks.append(hunk)
        elif hunk and line == r"\ No newline at end of file":
            hunk.lines.append(DiffLine(kind="note", text=line))
        elif hunk and line and line[0] in " +-":
            prefix = line[0]
            hunk.lines.append(DiffLine(
                kind={" ": "context", "+": "addition", "-": "deletion"}[prefix],
                text=line[1:],
                old_line=old if prefix != "+" else None,
                new_line=new if prefix != "-" else None,
            ))
            old += prefix != "+"
            new += prefix != "-"
        else:
            complete = False
    return hunks, bool(hunk and complete and (
        old, new
    ) == (hunk.old.start + hunk.old.count, hunk.new.start + hunk.new.count))


def changed_file(data: dict) -> ChangedFile:
    patch = data.get("patch")
    additions, deletions = data["additions"], data["deletions"]
    hunks = []
    if not patch:
        patch_status = "unavailable"
    elif len(patch.encode()) > MAX_PATCH_BYTES or patch.count("\n") >= MAX_PATCH_LINES:
        patch_status = "too_large"
    else:
        hunks, complete = parse_patch(patch)
        supplied = [line.kind for hunk in hunks for line in hunk.lines]
        complete &= (supplied.count("addition"), supplied.count("deletion")) == (additions, deletions)
        patch_status = "available" if complete else "truncated"
    status = data["status"]
    return ChangedFile(
        path=data["filename"],
        previous_path=data.get("previous_filename"),
        status={"added": "added", "modified": "modified", "removed": "deleted",
                "renamed": "renamed"}.get(status, "unsupported"),
        github_status=status, additions=additions, deletions=deletions,
        patch_status=patch_status, hunks=hunks,
    )


class GitHubPullRequests:
    def __init__(self, http: httpx.AsyncClient, repo_id: str, signed_in: bool):
        self.http = http
        self.repo_id = repo_id
        self.signed_in = signed_in
        self._source_cache: dict[tuple[str, str], bytes] | None = None
        self._source_cache_bytes = 0

    @property
    def root(self) -> str:
        return f"/repos/{self.repo_id}"

    async def get(self, path: str, missing: str, **params):
        try:
            response = await self.http.get(path, params=params)
        except httpx.TimeoutException:
            raise HTTPException(504, "GitHub did not respond in time.") from None
        except httpx.RequestError:
            raise HTTPException(502, "Could not reach GitHub.") from None
        code = response.status_code
        if code == 429 or (code == 403 and (
            response.headers.get("x-ratelimit-remaining") == "0"
            or "retry-after" in response.headers
            or "secondary rate limit" in response.text.lower()
        )):
            retry = response.headers.get("retry-after", "")
            headers = {"Retry-After": retry} if retry.isascii() and retry.isdigit() else None
            raise HTTPException(429, "GitHub rate limit reached. Wait before trying again.", headers)
        if code == 401:
            raise HTTPException(401, "GitHub authentication failed. Reconnect your GitHub account.")
        if code == 403:
            raise HTTPException(403, "GitHub denied access. Check repository permissions and organization SSO.")
        if code in (301, 302, 307, 308):
            raise HTTPException(409, "GitHub moved this resource. Connect the repository using its current name.")
        if code == 404:
            raise HTTPException(404, missing)
        if code != 200:
            raise HTTPException(502, "GitHub could not complete the request.")
        try:
            return response.json(), bool(_NEXT_LINK.search(response.headers.get("link", "")))
        except ValueError:
            raise HTTPException(502, "GitHub returned an invalid response.") from None

    async def authorize(self) -> dict:
        data, _ = await self.get(self.root, "Repository not found or inaccessible on GitHub.")
        is_public = data.get("private") is False and data.get("visibility", "public") == "public"
        if not is_public and not self.signed_in:
            raise HTTPException(404, "Repository not found or inaccessible on GitHub.")
        if normalize_repo_id(data["full_name"]) != self.repo_id:
            raise HTTPException(409, "Connect the repository using its current GitHub name.")
        return data

    async def detail(self, number: int) -> PullRequest:
        data, _ = await self.get(f"{self.root}/pulls/{number}", "Pull request not found on GitHub.")
        merged = data["merged"]
        return PullRequest(
            number=data["number"], title=data["title"], description=data.get("body"),
            author=(data.get("user") or {}).get("login"), created_at=data["created_at"],
            updated_at=data["updated_at"], status="merged" if merged else data["state"],
            merged_at=data.get("merged_at"), base=data["base"], head=data["head"],
            changed_files=data["changed_files"], additions=data["additions"], deletions=data["deletions"],
            url=f"https://github.com/{self.repo_id}/pull/{number}",
        )

    async def list(self, status: str, query: str, page: int, per_page: int) -> PullPage:
        query = query.strip()
        if number := re.fullmatch(r"#?([1-9][0-9]{0,9})", query):
            try:
                pr = await self.detail(int(number[1]))
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
                return PullPage(items=[], page=page, has_next=False)
            items = [pr] if page == 1 and status in ("all", pr.status) else []
            return PullPage(items=items, page=page, has_next=False)

        limited = False
        if query or status in ("closed", "merged"):
            # Treat search input as text. Only server-controlled terms can be qualifiers.
            phrase = " ".join(re.findall(r"[\w.-]+", query))
            if query and not phrase:
                return PullPage(items=[], page=page, has_next=False)
            qualifier = {"all": "", "open": "is:open", "closed": "is:closed is:unmerged",
                         "merged": "is:merged"}[status]
            search = f"repo:{self.repo_id} is:pr {qualifier}"
            if phrase:
                search += f' "{phrase}" in:title,body'
            if (page - 1) * per_page >= 1000:
                return PullPage(items=[], page=page, has_next=False, limited=True)
            result, more = await self.get(
                "/search/issues", "GitHub search is unavailable for this repository.",
                q=search, sort="updated", order="desc", page=page, per_page=per_page,
            )
            expected_repo = f"https://api.github.com{self.root}"
            entries = [item for item in result["items"]
                       if item.get("repository_url", "").lower() == expected_repo and item.get("pull_request")]
            limited = result["incomplete_results"] or result["total_count"] > 1000
            more &= page * per_page < 1000
        else:
            entries, more = await self.get(
                f"{self.root}/pulls", "Pull requests are unavailable for this repository.",
                state=status, sort="updated", direction="desc", page=page, per_page=per_page,
            )

        # The list/search APIs omit per-PR diff statistics. Cap the fan-out per page.
        tasks = [asyncio.create_task(self.detail(item["number"])) for item in entries]
        try:
            items = await asyncio.gather(*tasks)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        return PullPage(
            items=[pr for pr in items if status in ("all", pr.status)],
            page=page, has_next=more, limited=limited,
        )

    async def files(self, pr: PullRequest, page: int) -> FilePage:
        entries, more = await self.get(
            f"{self.root}/pulls/{pr.number}/files", "Changed files are unavailable on GitHub.",
            page=page, per_page=FILES_PER_PAGE,
        )
        current = await self.detail(pr.number)
        if (pr.base, pr.head, pr.updated_at) != (current.base, current.head, current.updated_at):
            raise HTTPException(409, "The pull request changed during the request. Reload it and try again.")
        return FilePage(
            items=[changed_file(item) for item in entries],
            page=page, has_next=more and page * FILES_PER_PAGE < GITHUB_FILE_LIMIT,
            limited=pr.changed_files > GITHUB_FILE_LIMIT
            or (not more and (page - 1) * FILES_PER_PAGE + len(entries) < pr.changed_files),
            base_sha=pr.base.sha, head_sha=pr.head.sha,
        )

    async def merge_base(self, pr: PullRequest) -> str:
        data, _ = await self.get(
            f"{self.root}/compare/{pr.base.sha}...{pr.head.sha}",
            "GitHub could not find the pull request comparison.", page=2, per_page=1,
        )
        sha = data["merge_base_commit"]["sha"]
        if not re.fullmatch(SHA_PATTERN, sha):
            raise ValueError("Invalid merge base")
        return sha

    def enable_request_source_cache(self) -> None:
        """Reuse exact source reads within one review request."""
        self._source_cache = {}
        self._source_cache_bytes = 0

    async def source(self, path: str, sha: str) -> bytes:
        key = (path, sha)
        cache = self._source_cache
        if cache is not None and key in cache:
            return cache[key]
        if any(segment in ("", ".", "..") for segment in path.split("/")):
            raise ValueError("Invalid GitHub file path")
        data, _ = await self.get(
            f"{self.root}/contents/{quote(path, safe='/')}",
            "GitHub could not retrieve this file at the requested commit.", ref=sha,
        )
        if not isinstance(data, dict) or data.get("type") != "file" or data.get("encoding") != "base64":
            raise ValueError("GitHub did not return a regular file with text content.")
        if data["size"] > 512 * 1024:
            raise ValueError("File exceeds the 512 KiB symbol analysis limit.")
        try:
            source = base64.b64decode("".join(data["content"].split()), validate=True)
        except binascii.Error:
            raise ValueError("GitHub returned invalid file content.") from None
        if len(source) != data["size"] or b"\x00" in source:
            raise ValueError("File is binary or its contents are incomplete.")
        try:
            source.decode("utf-8")
        except UnicodeDecodeError:
            raise ValueError("File is not UTF-8 text.") from None
        if cache is not None and key not in cache and self._source_cache_bytes + len(source) <= 12 * 1024 * 1024:
            cache[key] = source
            self._source_cache_bytes += len(source)
        return source
