"""API routes for Neo4j Knowledge Graph construction, indexing, visualization, and semantic queries."""

import asyncio
import logging
import re
import time as _time
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel

from app.agent import run_agent
from app.bm25_index import build_bm25_index, clear_bm25_index, search_bm25
from app.config import configure_tls, get_settings
from app.graph import (
    clear_repository_graph,
    create_neo4j_driver,
    ensure_schema_constraints,
    get_graph_elements,
    get_graph_stats,
    ingest_repository_graph,
)
from app.parser import is_parsable_path
from app.pull_requests import SHA_PATTERN
from app.models import (
    FileParseResult,
    GraphElementsResponse,
    GraphIndexRequest,
    GraphIndexSummary,
    GraphStatsResponse,
)
from app.neo4j_queries import (
    query_connection,
    query_graph_search,
    query_impact,
    query_node_detail,
    query_repo_files,
)
from app.repo_id import normalize_repo_id
from app.routes.parse import _parse_and_chunk_content
from app.vector_store import create_qdrant_client, delete_repo_chunks, upsert_chunks

logger = logging.getLogger(__name__)

async def _require_graph_access(repo_id: str, request: Request, response: Response):
    from main import _require_repository_access

    response.headers["Cache-Control"] = "private, no-store"
    return await _require_repository_access(repo_id, request)


graph_router = APIRouter(tags=["Knowledge Graph"], dependencies=[Depends(_require_graph_access)])


def _normalize_or_400(repo_id: str) -> str:
    """Validate and normalize incoming repository ID to canonical 'owner/repo'."""
    try:
        return normalize_repo_id(repo_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


def _get_neo4j_driver(request: Request):
    """Retrieve driver from app.state or lazy-initialize from settings if missing."""
    driver = getattr(request.app.state, "neo4j", None)
    if not driver:
        from app.config import configure_tls, get_settings
        configure_tls()
        settings = get_settings()
        driver = create_neo4j_driver(
            settings.NEO4J_URI,
            settings.NEO4J_USERNAME,
            settings.NEO4J_PASSWORD.get_secret_value(),
        )
        request.app.state.neo4j = driver
    return driver


def _get_qdrant_client(request: Request):
    """Retrieve Qdrant client from app.state or lazy-initialize from settings."""
    client = getattr(request.app.state, "qdrant", None)
    if not client:
        configure_tls()
        settings = get_settings()
        client = create_qdrant_client(
            settings.QDRANT_URL,
            settings.QDRANT_API_KEY.get_secret_value(),
        )
        request.app.state.qdrant = client
    return client


# ---------------------------------------------------------------------------
# Graph Indexing
# ---------------------------------------------------------------------------


@graph_router.post("/api/repos/{repo_id:path}/graph/index", response_model=GraphIndexSummary)
async def api_index_repo_graph(
    repo_id: str,
    request: Request,
    body: GraphIndexRequest | None = None,
):
    """Index a repository's code files into the Neo4j Knowledge Graph, Qdrant vector store, and BM25 index.

    1. Fetches repository default branch file tree via GitHub API.
    2. Filters blobs matching target extensions (e.g. .py, .js, .ts, .tsx).
    3. Fetches files concurrently (bounded by semaphore) and parses into AST symbols and code chunks.
    4. Safely prunes existing repository nodes (if clear_existing=True) to avoid stale data.
    5. Ingests Repository, File, Class, Method, Function, Interface, Import, and CodeChunk nodes.
    6. Creates CONTAINS, DEFINES, IMPORTS, HAS_CHUNK, INHERITS, and exact CALLS relationships.
    7. Embeds CodeChunks into Qdrant Cloud and constructs an in-memory/disk-cached BM25 index.
    """
    import httpx
    import main

    req_body = body or GraphIndexRequest()
    _t0 = _time.monotonic()
    logger.info("[graph/index] START repo_id=%r max_files=%d clear_existing=%s",
                repo_id, req_body.max_files, req_body.clear_existing)
    allowed_exts = {ext.lower() for ext in req_body.extensions}
    settings = get_settings()
    db = settings.NEO4J_DATABASE

    clean_repo_id = _normalize_or_400(repo_id)

    # Resolve repo & access token
    sess = main._get_session_from_request(request)
    token = sess["access_token"] if sess else None
    logger.info("[graph/index] Resolving repo_id=%r (authenticated=%s)", clean_repo_id, bool(token))
    owner, repo, default_branch = await main._resolve_public_repo(
        clean_repo_id, token, sess
    )
    canonical_repo_id = normalize_repo_id(f"{owner}/{repo}")
    _, metadata, signed_in = await main._require_repository_access(canonical_repo_id, request)
    allow_replace = main._can_manage_index(metadata, signed_in)
    logger.info("[graph/index] Resolved to %s/%s branch=%s (%.1fs)",
                owner, repo, default_branch, _time.monotonic() - _t0)

    # Resolve the branch once and pin both the tree and contents to that commit.
    github_repo = f"{main._GITHUB_PUBLIC_REPO_URL}/{owner}/{repo}"
    req_headers = main._get_github_headers(token)

    try:
        async with httpx.AsyncClient(timeout=20.0) as http:
            commit = await http.get(f"{github_repo}/commits/{quote(default_branch, safe='')}", headers=req_headers)
            if commit.status_code != 200:
                raise HTTPException(commit.status_code, "Could not resolve the indexing branch on GitHub.")
            try:
                indexed_sha = commit.json()["sha"]
                if not isinstance(indexed_sha, str) or not re.fullmatch(SHA_PATTERN, indexed_sha):
                    raise ValueError("Invalid Git commit SHA")
            except (ValueError, KeyError, TypeError):
                raise HTTPException(502, "GitHub did not return a valid indexing commit.") from None
            resp = await http.get(
                f"{github_repo}/git/trees/{indexed_sha}", params={"recursive": "1"}, headers=req_headers,
            )
    except httpx.TimeoutException:
        raise HTTPException(status_code=502, detail="GitHub API request timed out")
    except httpx.RequestError:
        raise HTTPException(status_code=502, detail="Could not reach GitHub API")

    if resp.status_code != 200:
        raise HTTPException(
            status_code=resp.status_code,
            detail=f"Failed to fetch repository tree from GitHub (HTTP {resp.status_code})",
        )

    tree_data = resp.json()
    raw_items = tree_data.get("tree", [])

    # Filter to eligible files
    eligible_paths = []
    excluded_supported = False
    for item in raw_items:
        if item.get("type") == "blob" and item.get("mode") != "120000":
            p = item.get("path", "")
            ext = "." + p.split(".")[-1].lower() if "." in p else ""
            if ext in allowed_exts:
                eligible_paths.append(p)
            elif is_parsable_path(p):
                excluded_supported = True

    def _select_representative_files(paths: list[str], max_cnt: int) -> list[str]:
        if len(paths) <= max_cnt:
            return paths
        groups: dict[str, list[str]] = {}
        for p in paths:
            parts = p.split("/")
            key = parts[0]
            if key in ("app", "src", "packages", "lib") and len(parts) > 1:
                key = f"{key}/{parts[1]}"
            groups.setdefault(key, []).append(p)

        def _group_priority(k: str) -> int:
            k_low = k.lower()
            if any(k_low.startswith(p) for p in ("src", "app", "lib", "packages", "core")):
                return 0
            if "test" in k_low:
                return 2
            if any(k_low.startswith(p) for p in ("example", "docs", "doc", "benchmark", "tutorial", "samples")):
                return 3
            return 1

        selected: list[str] = []
        ordered_keys = sorted(groups.keys(), key=_group_priority)
        group_iters = {k: list(groups[k]) for k in ordered_keys}
        while len(selected) < max_cnt and any(group_iters.values()):
            for k in ordered_keys:
                if group_iters[k]:
                    selected.append(group_iters[k].pop(0))
                    if len(selected) >= max_cnt:
                        break
        return selected

    target_paths = _select_representative_files(eligible_paths, req_body.max_files)
    logger.info("[graph/index] eligible=%d target=%d files to fetch+parse concurrently",
                len(eligible_paths), len(target_paths))

    parsed_results: list[FileParseResult] = []
    file_contents: dict[str, str] = {}
    failed_files: list[dict[str, str]] = []

    # Concurrent fetch bounded by Semaphore(10) to respect rate limits while accelerating index
    sem = asyncio.Semaphore(10)

    async def _fetch_and_parse(file_path: str):
        async with sem:
            try:
                clean_path, text_content, file_size, language = (
                    await main._fetch_repo_file_content(canonical_repo_id, file_path, request, ref=indexed_sha)
                )
                if clean_path != file_path:
                    raise ValueError("GitHub path did not resolve to the indexed tree entry.")
                parse_res = _parse_and_chunk_content(
                    content=text_content,
                    path=clean_path,
                    repo_id=canonical_repo_id,
                    display_language=language,
                )
                return ("ok", clean_path, text_content, parse_res)
            except Exception as _exc:
                logger.warning("[graph/index] skipping %s: %s", file_path, _exc)
                return ("err", file_path, str(_exc), None)

    fetch_tasks = [_fetch_and_parse(fp) for fp in target_paths]
    fetch_outcomes = await asyncio.gather(*fetch_tasks)

    for outcome, p1, p2, parse_res in fetch_outcomes:
        if outcome == "ok":
            clean_path = p1
            text_content = p2
            parsed_results.append(parse_res)
            file_contents[clean_path] = text_content
        else:
            failed_files.append({"path": p1, "reason": p2})

    logger.info("[graph/index] fetch+parse done: %d/%d files OK, %d failed (%.1fs)",
                len(parsed_results), len(target_paths), len(failed_files), _time.monotonic() - _t0)

    if not parsed_results:
        return GraphIndexSummary(
            repo_id=canonical_repo_id, success=False,
            error="No supported source files could be indexed for the resolved commit.",
            files_failed=len(failed_files), failed_files=failed_files,
        )

    # Ingest into Neo4j
    driver = _get_neo4j_driver(request)
    repo_meta = {
        "repo_id": canonical_repo_id,
        "repo_name": repo,
        "full_name": f"{owner}/{repo}",
        "owner": owner,
        "default_branch": default_branch,
        "indexed_commit_sha": indexed_sha,
        "allow_replace": allow_replace,
        "index_partial": (
            bool(tree_data.get("truncated")) or excluded_supported or len(parsed_results) < len(eligible_paths)
            or any(item.has_syntax_errors or not item.analyzed for item in parsed_results)
        ),
    }

    logger.info("[graph/index] Starting Neo4j ingestion for %s/%s", owner, repo)
    try:
        summary = await ingest_repository_graph(
            driver=driver,
            repo_info=repo_meta,
            parsed_files=parsed_results,
            file_contents=file_contents,
            database=db,
            clear_existing=req_body.clear_existing,
        )
    except PermissionError:
        raise HTTPException(403, "Only a repository administrator can change an existing DevGraph index.") from None
    except Exception as exc:
        logger.error("[graph/index] Neo4j ingestion FAILED for %s/%s: %s", owner, repo, exc, exc_info=True)
        raise HTTPException(status_code=503, detail="Neo4j could not complete indexing. Check the database connection and try again.") from None

    # Set accurate failures
    summary.files_failed = len(failed_files)
    summary.failed_files = failed_files

    # Ingest into Qdrant Vector Store and BM25 Okapi Index
    all_chunks = []
    for pr in parsed_results:
        all_chunks.extend(pr.chunks)

    qdrant_client = _get_qdrant_client(request)
    search_warnings = []
    if qdrant_client and all_chunks:
        try:
            if req_body.clear_existing:
                await delete_repo_chunks(qdrant_client, canonical_repo_id)
            indexed_chunks = await upsert_chunks(qdrant_client, canonical_repo_id, all_chunks)
            logger.info("[graph/index] Qdrant indexed %d chunks for %s", indexed_chunks, canonical_repo_id)
            if indexed_chunks < len(all_chunks):
                search_warnings.append(f"Qdrant indexed {indexed_chunks} of {len(all_chunks)} chunks. Vector search may be incomplete.")
        except Exception as q_exc:
            logger.warning("[graph/index] Qdrant indexing failed (%s)", type(q_exc).__name__)
            search_warnings.append("Qdrant indexing failed. Graph and keyword search remain available.")

    if all_chunks:
        try:
            if req_body.clear_existing:
                clear_bm25_index(canonical_repo_id)
            build_bm25_index(canonical_repo_id, all_chunks)
            logger.info("[graph/index] BM25 indexed %d chunks for %s", len(all_chunks), canonical_repo_id)
        except Exception as b_exc:
            logger.warning("[graph/index] BM25 indexing failed (%s)", type(b_exc).__name__)
            search_warnings.append("Keyword indexing failed.")

    logger.info("[graph/index] COMPLETE %s/%s — files=%d (failed=%d) nodes=%d rels=%d chunks=%d total=%.1fs",
                owner, repo, summary.files_indexed, summary.files_failed, summary.nodes_created,
                summary.relationships_created, len(all_chunks), _time.monotonic() - _t0)

    summary.warnings = search_warnings

    # Update in-memory registry status and persist
    for reg_key in (canonical_repo_id, clean_repo_id):
        cached = main._PUBLIC_REPOS.get(reg_key)
        if cached and isinstance(cached, dict):
            cached["repo_id"] = canonical_repo_id
            cached["state"] = "ready"
            cached["stage"] = "Knowledge graph indexed." + (" " + " ".join(search_warnings) if search_warnings else "")
            cached["progress"] = 100
            cached["files_done"] = summary.files_indexed
            cached["files_total"] = summary.files_indexed
            cached["symbols_count"] = summary.symbols_indexed
            cached["edges_count"] = summary.relationships_created
            cached["file_count"] = summary.files_indexed
            cached["symbol_count"] = summary.symbols_indexed
            cached["edge_count"] = summary.relationships_created
            break

    if hasattr(main, "_save_repos_to_disk"):
        main._save_repos_to_disk()

    return summary


# ---------------------------------------------------------------------------
# Graph Visualizations & Stats
# ---------------------------------------------------------------------------


@graph_router.get("/api/repos/{repo_id:path}/graph/stats", response_model=GraphStatsResponse)
async def api_get_repo_graph_stats(
    repo_id: str,
    request: Request,
):
    """Retrieve detailed Knowledge Graph node and relationship counts for a repository."""
    clean_repo_id = _normalize_or_400(repo_id)
    settings = get_settings()
    db = settings.NEO4J_DATABASE
    driver = _get_neo4j_driver(request)
    return await get_graph_stats(driver, clean_repo_id, database=db)


@graph_router.get("/api/repos/{repo_id:path}/graph", response_model=GraphElementsResponse)
async def api_get_repo_graph_elements(
    repo_id: str,
    request: Request,
    limit: int = Query(500, ge=1, le=2000, description="Max relationships to return"),
):
    """Retrieve graph nodes and edges for visualization and traversal."""
    clean_repo_id = _normalize_or_400(repo_id)
    settings = get_settings()
    db = settings.NEO4J_DATABASE
    driver = _get_neo4j_driver(request)
    return await get_graph_elements(driver, clean_repo_id, limit=limit, database=db)


@graph_router.delete("/api/repos/{repo_id:path}/graph")
async def api_delete_repo_graph(
    repo_id: str,
    request: Request,
):
    """Safely delete all knowledge graph entities belonging strictly to a repository."""
    from main import _can_manage_index, _require_repository_access

    clean_repo_id, metadata, signed_in = await _require_repository_access(repo_id, request)
    if not _can_manage_index(metadata, signed_in):
        raise HTTPException(403, "Only a repository administrator can delete its DevGraph index.")
    settings = get_settings()
    db = settings.NEO4J_DATABASE
    driver = _get_neo4j_driver(request)

    deleted_count = await clear_repository_graph(
        driver=driver,
        repo_id=clean_repo_id,
        database=db,
        delete_repo_node=True,
    )

    # Clear vectors and BM25 index as well
    qdrant = _get_qdrant_client(request)
    if qdrant:
        try:
            await delete_repo_chunks(qdrant, clean_repo_id)
        except Exception:
            pass
    clear_bm25_index(clean_repo_id)

    return {
        "repo_id": clean_repo_id,
        "deleted_nodes": deleted_count,
        "message": f"Successfully cleared graph entities for repository '{clean_repo_id}'.",
    }


# ---------------------------------------------------------------------------
# Deep Relational Queries: Node Detail, Connection, Impact, Files
# ---------------------------------------------------------------------------


@graph_router.get("/api/repos/{repo_id:path}/node/{node_id:path}")
async def api_get_node_detail(
    repo_id: str,
    node_id: str,
    request: Request,
):
    """Get detailed metadata, callers, callees, imports, and inheritance for a node."""
    clean_repo_id = _normalize_or_400(repo_id)
    settings = get_settings()
    driver = _get_neo4j_driver(request)
    detail = await query_node_detail(driver, clean_repo_id, node_id, database=settings.NEO4J_DATABASE)
    if not detail:
        raise HTTPException(
            status_code=404,
            detail=f"Node '{node_id}' not found in repository '{clean_repo_id}'.",
        )
    return detail


@graph_router.get("/api/repos/{repo_id:path}/connection")
async def api_get_connection(
    repo_id: str,
    source: str = Query(..., description="Source node id or name"),
    target: str = Query(..., description="Target node id or name"),
    request: Request = None,
):
    """Calculate shortest path connectivity between two symbols or files."""
    clean_repo_id = _normalize_or_400(repo_id)
    settings = get_settings()
    driver = _get_neo4j_driver(request)
    return await query_connection(driver, clean_repo_id, source, target, database=settings.NEO4J_DATABASE)


class ImpactRequestBody(BaseModel):
    targets: list[str]
    depth: int = 3


@graph_router.post("/api/repos/{repo_id:path}/impact")
async def api_get_impact(
    repo_id: str,
    body: ImpactRequestBody,
    request: Request,
):
    """Run blast radius impact analysis for modified target symbols."""
    clean_repo_id = _normalize_or_400(repo_id)
    settings = get_settings()
    driver = _get_neo4j_driver(request)
    return await query_impact(
        driver, clean_repo_id, body.targets, depth=body.depth, database=settings.NEO4J_DATABASE
    )


@graph_router.get("/api/repos/{repo_id:path}/files")
async def api_get_repo_files(
    repo_id: str,
    request: Request,
):
    """List indexed files and their defined symbols from the knowledge graph."""
    clean_repo_id = _normalize_or_400(repo_id)
    settings = get_settings()
    driver = _get_neo4j_driver(request)
    return await query_repo_files(driver, clean_repo_id, database=settings.NEO4J_DATABASE)


# ---------------------------------------------------------------------------
# Search: Combined Graph Symbols + BM25 Chunks
# ---------------------------------------------------------------------------


@graph_router.get("/api/repos/{repo_id:path}/search")
async def api_search_repo(
    repo_id: str,
    q: str = Query(..., description="Search query string"),
    request: Request = None,
):
    """Unified search across symbol names, files, and code chunks."""
    clean_repo_id = _normalize_or_400(repo_id)
    settings = get_settings()
    driver = _get_neo4j_driver(request)

    # Search symbols & files in Neo4j
    graph_matches = await query_graph_search(driver, clean_repo_id, q, limit=15, database=settings.NEO4J_DATABASE)

    # Search code chunks via BM25
    bm25_matches = search_bm25(clean_repo_id, q, limit=15)
    code_matches = [
        {
            "id": c.get("chunk_id", ""),
            "type": "code",
            "name": c.get("symbol_name") or c.get("file_path", ""),
            "file_path": c.get("file_path", ""),
            "line": c.get("start_line", 1),
            "match_snippet": c.get("content", "")[:300],
            "score": c.get("score", 0.0),
        }
        for c in bm25_matches
    ]

    all_matches = graph_matches + code_matches
    return {
        "query": q,
        "matches": all_matches,
        "total": len(all_matches),
    }


# ---------------------------------------------------------------------------
# Q&A Agent with Citations & Verification
# ---------------------------------------------------------------------------


class AskRequestBody(BaseModel):
    question: str


@graph_router.post("/api/repos/{repo_id:path}/ask")
async def api_ask_question(
    repo_id: str,
    body: AskRequestBody,
    request: Request,
):
    """Answer questions about the codebase using Hybrid Graph RAG and citation verification."""
    clean_repo_id = _normalize_or_400(repo_id)
    settings = get_settings()
    driver = _get_neo4j_driver(request)
    qdrant = _get_qdrant_client(request)

    response = await run_agent(
        question=body.question,
        repo_id=clean_repo_id,
        qdrant_client=qdrant,
        neo4j_driver=driver,
        database=settings.NEO4J_DATABASE,
    )
    if not response["answer"].strip():
        raise HTTPException(503, "The repository assistant could not retrieve usable context. Try again after checking the index.")
    return response


# ---------------------------------------------------------------------------
# Retry Indexing
# ---------------------------------------------------------------------------


@graph_router.post("/api/repos/{repo_id:path}/retry")
async def api_retry_repo_indexing(
    repo_id: str,
    request: Request,
):
    """Re-trigger indexing for a repository with a clean slate."""
    req_body = GraphIndexRequest(clear_existing=True, max_files=500)
    return await api_index_repo_graph(repo_id=repo_id, request=request, body=req_body)
