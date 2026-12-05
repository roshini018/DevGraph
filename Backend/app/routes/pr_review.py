"""API routes for GitHub Pull Request Diff Analysis, AST Blast-Radius Impact, and AI Code Review."""

import asyncio
import json
import logging
import re
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
import httpx
from pydantic import BaseModel

from app.agent import _llm_generate
from app.chunker import extract_symbols
from app.config import get_settings
from app.neo4j_queries import query_impact
from app.parser import is_parsable_path, parse_source
from app.routes.graph import _get_neo4j_driver

logger = logging.getLogger(__name__)

pr_review_router = APIRouter(tags=["PR Review"])

_HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")


def _extract_changed_line_ranges(patch: str) -> list[tuple[int, int]]:
    """Parse unified git diff patch headers into 1-indexed (start, end) changed line ranges on head."""
    ranges: list[tuple[int, int]] = []
    if not patch:
        return ranges
    for line in patch.splitlines():
        m = _HUNK_RE.match(line)
        if m:
            start = int(m.group(1))
            count = int(m.group(2)) if m.group(2) is not None else 1
            end = max(start, start + max(0, count - 1))
            ranges.append((start, end))
    return ranges


def _ranges_overlap(a_start: int, a_end: int, ranges: list[tuple[int, int]]) -> bool:
    for b_start, b_end in ranges:
        if a_start <= b_end and b_start <= a_end:
            return True
    return False


@pr_review_router.get("/api/repos/{repo_id:path}/pulls")
async def api_list_repo_pulls(
    repo_id: str,
    request: Request,
    state: str = Query("all", pattern="^(open|closed|all)$"),
):
    """List open and recent Pull Requests for a GitHub repository."""
    import main

    sess = main._get_session_from_request(request)
    token = sess["access_token"] if sess else None
    owner, repo, _default_branch = await main._resolve_public_repo(repo_id, token, sess)

    url = f"{main._GITHUB_PUBLIC_REPO_URL}/{owner}/{repo}/pulls"
    headers = main._get_github_headers(token)

    try:
        async with httpx.AsyncClient(timeout=15.0) as http:
            resp = await http.get(
                url,
                headers=headers,
                params={"state": state, "sort": "updated", "direction": "desc", "per_page": 20},
            )
    except httpx.TimeoutException:
        raise HTTPException(status_code=502, detail="GitHub Pulls API timed out.")
    except httpx.RequestError:
        raise HTTPException(status_code=502, detail="Could not reach GitHub Pulls API.")

    if resp.status_code == 403:
        raise HTTPException(status_code=502, detail="GitHub API rate limit exceeded while fetching Pull Requests.")
    if resp.status_code != 200:
        raise HTTPException(status_code=resp.status_code, detail=f"GitHub API returned HTTP {resp.status_code}")

    pulls = resp.json()
    return {
        "repo_id": f"{owner}/{repo}",
        "pulls": [
            {
                "number": p.get("number"),
                "title": p.get("title", ""),
                "state": "merged" if p.get("merged_at") else p.get("state", "open"),
                "author": (p.get("user") or {}).get("login", "unknown"),
                "author_avatar": (p.get("user") or {}).get("avatar_url", ""),
                "head_branch": (p.get("head") or {}).get("ref", ""),
                "base_branch": (p.get("base") or {}).get("ref", ""),
                "created_at": p.get("created_at", ""),
                "updated_at": p.get("updated_at", ""),
                "html_url": p.get("html_url", ""),
                "draft": bool(p.get("draft", False)),
            }
            for p in pulls
            if isinstance(p, dict)
        ],
    }


class PRReviewRequest(BaseModel):
    depth: int = 3


@pr_review_router.post("/api/repos/{repo_id:path}/pulls/{pr_number}/review")
async def api_review_pull_request(
    repo_id: str,
    pr_number: int,
    request: Request,
    body: PRReviewRequest | None = None,
):
    """Run AST symbol diff mapping, Neo4j blast-radius impact, and AI architectural review on a PR."""
    import main

    req_body = body or PRReviewRequest()
    sess = main._get_session_from_request(request)
    token = sess["access_token"] if sess else None
    owner, repo, default_branch = await main._resolve_public_repo(repo_id, token, sess)
    headers = main._get_github_headers(token)

    pr_url = f"{main._GITHUB_PUBLIC_REPO_URL}/{owner}/{repo}/pulls/{pr_number}"
    files_url = f"{pr_url}/files"

    try:
        async with httpx.AsyncClient(timeout=20.0) as http:
            pr_resp, files_resp = await asyncio.gather(
                http.get(pr_url, headers=headers),
                http.get(files_url, headers=headers, params={"per_page": 40}),
            )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to fetch PR #{pr_number} from GitHub: {exc}",
        ) from exc

    if pr_resp.status_code != 200:
        raise HTTPException(
            status_code=pr_resp.status_code,
            detail=f"Could not fetch PR #{pr_number} from GitHub (HTTP {pr_resp.status_code}).",
        )
    if files_resp.status_code != 200:
        raise HTTPException(
            status_code=files_resp.status_code,
            detail=f"Could not fetch changed files for PR #{pr_number}.",
        )

    pr_meta = pr_resp.json()
    pr_files_raw = files_resp.json()
    head_sha = (pr_meta.get("head") or {}).get("sha") or default_branch

    changed_files: list[dict[str, Any]] = []
    modified_symbols: list[dict[str, Any]] = []
    impact_targets: list[str] = []

    async with httpx.AsyncClient(timeout=15.0) as http:
        for f in pr_files_raw[:25]:
            filename = f.get("filename", "")
            status = f.get("status", "modified")
            patch = f.get("patch", "")
            hunk_ranges = _extract_changed_line_ranges(patch)

            file_entry: dict[str, Any] = {
                "filename": filename,
                "status": status,
                "additions": f.get("additions", 0),
                "deletions": f.get("deletions", 0),
                "changes": f.get("changes", 0),
                "patch": patch[:4000],
                "modified_symbols": [],
            }
            impact_targets.append(filename)

            if status != "removed" and is_parsable_path(filename):
                # Fetch head file text for deterministic AST symbol mapping
                raw_url = f"https://raw.githubusercontent.com/{owner}/{repo}/{head_sha}/{filename}"
                try:
                    raw_resp = await http.get(raw_url, headers=headers if token else {})
                    if raw_resp.status_code == 200 and b"\x00" not in raw_resp.content:
                        text_content = raw_resp.content.decode("utf-8", errors="replace")
                        tree, src_bytes, lang, _, _ = parse_source(text_content, filename)
                        if tree and lang:
                            syms = extract_symbols(tree, src_bytes, lang)
                            for s in syms:
                                if s.kind in ("function", "method", "class", "interface"):
                                    if not hunk_ranges or _ranges_overlap(s.start_line, s.end_line, hunk_ranges):
                                        sym_info = {
                                            "name": s.name,
                                            "kind": s.kind,
                                            "file": filename,
                                            "start_line": s.start_line,
                                            "end_line": s.end_line,
                                            "signature": s.signature or s.name,
                                        }
                                        file_entry["modified_symbols"].append(sym_info)
                                        modified_symbols.append(sym_info)
                                        impact_targets.append(s.name)
                except Exception as exc:
                    logger.debug("Skipping AST symbol diff for %s: %s", filename, exc)

            changed_files.append(file_entry)

    # Query Neo4j Knowledge Graph for blast-radius impact of changed files & AST symbols
    settings = get_settings()
    driver = _get_neo4j_driver(request)
    impact_summary: dict[str, Any] = {
        "target_ids": list(dict.fromkeys(impact_targets)),
        "impacted_nodes": [],
        "total_impacted": 0,
        "max_depth": req_body.depth,
    }
    if impact_targets:
        try:
            impact_summary = await query_impact(
                driver,
                f"{owner}/{repo}",
                list(dict.fromkeys(impact_targets)),
                depth=req_body.depth,
                database=settings.NEO4J_DATABASE,
            )
        except Exception as exc:
            logger.warning("Neo4j PR impact lookup warning: %s", exc)

    impacted_nodes = impact_summary.get("impacted_nodes", [])
    direct_count = sum(1 for n in impacted_nodes if n.get("distance") == 1)
    transitive_count = sum(1 for n in impacted_nodes if n.get("distance", 0) > 1)
    has_tests_in_pr = any("test" in cf["filename"].lower() for cf in changed_files)
    risk_level = (
        "high"
        if direct_count > 5 or (len(changed_files) > 8 and not has_tests_in_pr)
        else ("medium" if direct_count >= 2 or len(modified_symbols) >= 3 else "low")
    )

    # Generate structured AI PR Review grounded in AST symbols, diff hunks, and Neo4j blast radius
    diff_context = "\n\n".join(
        f"File: {cf['filename']} ({cf['status']}, +{cf['additions']}/-{cf['deletions']})\n"
        f"Modified AST Symbols: {', '.join(s['name'] for s in cf['modified_symbols']) or 'file-level'}\n"
        f"```diff\n{cf['patch'][:1500]}\n```"
        for cf in changed_files[:8]
    )
    impact_context = "\n".join(
        f"- {n['node_id']} (distance={n['distance']}, risk={n['risk']})"
        for n in impacted_nodes[:15]
    )

    prompt = (
        f"You are DevGraph PR Reviewer analyzing PR #{pr_number} in {owner}/{repo}.\n"
        f"Title: {pr_meta.get('title', '')}\n"
        f"Description: {(pr_meta.get('body') or '')[:600]}\n"
        f"Risk Level (Graph Blast Radius): {risk_level.upper()} ({direct_count} direct, {transitive_count} transitive impacted nodes)\n\n"
        f"Neo4j Impacted Dependents:\n{impact_context or 'No upstream callers indexed yet.'}\n\n"
        f"Changed Files & Diff Hunks:\n{diff_context}\n\n"
        "Return valid JSON ONLY (no markdown fences) with keys:\n"
        '{"summary": "2-3 sentence architectural summary", '
        '"findings": [{"severity": "critical|warning|info", "file": "path", "line": 1, "symbol": "name", "title": "short title", "description": "explanation", "suggestion": "concrete fix or check"}]}'
    )

    ai_summary = ""
    findings: list[dict[str, Any]] = []
    raw_llm = await _llm_generate(prompt)
    if raw_llm:
        cleaned = raw_llm.strip()
        if cleaned.startswith("```"):
            cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.DOTALL).strip()
        try:
            parsed = json.loads(cleaned)
            ai_summary = str(parsed.get("summary", ""))
            if isinstance(parsed.get("findings"), list):
                findings = parsed["findings"][:8]
        except Exception:
            ai_summary = raw_llm[:500]

    # Deterministic grounded fallback findings when LLM JSON is unavailable
    if not ai_summary:
        ai_summary = (
            f"PR #{pr_number} modifies {len(changed_files)} file(s) and {len(modified_symbols)} AST symbol(s). "
            f"Knowledge Graph impact analysis detected {direct_count} direct and {transitive_count} transitive dependents "
            f"(overall blast-radius risk: {risk_level.upper()})."
        )
    if not findings:
        if not has_tests_in_pr and modified_symbols:
            findings.append({
                "severity": "warning",
                "file": modified_symbols[0]["file"],
                "line": modified_symbols[0]["start_line"],
                "symbol": modified_symbols[0]["name"],
                "title": "No test files modified in this PR",
                "description": f"{len(modified_symbols)} symbol(s) were changed without accompanying test updates.",
                "suggestion": "Add or update unit tests covering modified behavior and edge cases.",
            })
        for sym in modified_symbols[:4]:
            findings.append({
                "severity": "info",
                "file": sym["file"],
                "line": sym["start_line"],
                "symbol": sym["name"],
                "title": f"Modified {sym['kind']}: {sym['name']}",
                "description": f"Signature `{sym['signature']}` overlaps changed diff hunks (lines {sym['start_line']}-{sym['end_line']}).",
                "suggestion": "Verify contract compatibility with downstream callers in Impact Analysis.",
            })

    return {
        "repo_id": f"{owner}/{repo}",
        "pr": {
            "number": pr_meta.get("number"),
            "title": pr_meta.get("title", ""),
            "body": pr_meta.get("body") or "",
            "state": "merged" if pr_meta.get("merged_at") else pr_meta.get("state", "open"),
            "author": (pr_meta.get("user") or {}).get("login", "unknown"),
            "head_branch": (pr_meta.get("head") or {}).get("ref", ""),
            "base_branch": (pr_meta.get("base") or {}).get("ref", ""),
            "html_url": pr_meta.get("html_url", ""),
            "additions": pr_meta.get("additions", 0),
            "deletions": pr_meta.get("deletions", 0),
            "changed_files_count": pr_meta.get("changed_files", len(changed_files)),
        },
        "risk_level": risk_level,
        "has_tests_in_pr": has_tests_in_pr,
        "summary": ai_summary,
        "changed_files": changed_files,
        "modified_symbols": modified_symbols,
        "impact": {
            "total_impacted": impact_summary.get("total_impacted", 0),
            "direct_count": direct_count,
            "transitive_count": transitive_count,
            "impacted_nodes": impacted_nodes[:25],
        },
        "findings": findings,
    }
