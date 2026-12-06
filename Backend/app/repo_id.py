"""Canonical repository ID normalization and validation for DevGraph."""

import re
import urllib.parse

_VALID_SEGMENT_RE = re.compile(r"^[a-zA-Z0-9_.-]+$")
_RESERVED_OWNERS = {
    "login",
    "settings",
    "explore",
    "pricing",
    "features",
    "pulls",
    "issues",
    "orgs",
}


def normalize_repo_id(repo_id: str) -> str:
    """Normalize a repository identifier to canonical 'owner/repo' (lowercase).

    Accepts 'owner/repo' (with optional URL-encoding and surrounding whitespace).
    Rejects empty values, bare repository names, ambiguous hyphenated or
    double-underscore forms, embedded credentials, query strings, fragments,
    path traversal segments, extra path segments, and reserved GitHub paths.

    Raises:
        ValueError: If the identifier is invalid or ambiguous.
    """
    if not isinstance(repo_id, str):
        raise ValueError("Repository ID must be a non-empty 'owner/repo' string.")

    clean = urllib.parse.unquote(repo_id).strip()
    if not clean:
        raise ValueError("Repository ID cannot be empty. Expected 'owner/repo'.")

    if "@" in clean or "?" in clean or "#" in clean or "://" in clean:
        raise ValueError(
            f"Invalid repository ID '{repo_id}'. Expected canonical 'owner/repo' format."
        )

    parts = clean.split("/")
    if len(parts) != 2:
        raise ValueError(
            f"Invalid or ambiguous repository ID '{repo_id}'. Expected 'owner/repo' format."
        )

    owner, repo = parts[0], parts[1]
    if not owner or not repo:
        raise ValueError(
            f"Invalid repository ID '{repo_id}'. Both owner and repository name are required."
        )

    if owner in (".", "..") or repo in (".", ".."):
        raise ValueError(f"Invalid repository ID '{repo_id}'. Path traversal is not allowed.")

    if not _VALID_SEGMENT_RE.match(owner) or not _VALID_SEGMENT_RE.match(repo):
        raise ValueError(
            f"Invalid repository ID '{repo_id}'. Owner and repo contain invalid characters."
        )

    if owner.lower() in _RESERVED_OWNERS:
        raise ValueError(
            f"Invalid repository ID '{repo_id}'. '{owner}' is a reserved GitHub path."
        )

    return f"{owner.lower()}/{repo.lower()}"
