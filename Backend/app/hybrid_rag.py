"""Hybrid RAG orchestrator combining Qdrant vector search, Okapi BM25, and Neo4j graph expansion."""

import asyncio
import logging
from typing import Any

from neo4j import AsyncDriver
from qdrant_client import AsyncQdrantClient

from app.bm25_index import build_bm25_index, has_bm25_index, search_bm25
from app.graph import get_candidate_repo_ids
from app.neo4j_queries import query_repo_chunks
from app.vector_store import search_chunks

logger = logging.getLogger(__name__)


def reciprocal_rank_fusion(
    dense_results: list[dict[str, Any]],
    bm25_results: list[dict[str, Any]],
    k: int = 60,
    top_n: int = 8,
) -> list[dict[str, Any]]:
    """Fuse dense vector and sparse BM25 rankings using Reciprocal Rank Fusion (RRF)."""
    scores: dict[str, float] = {}
    items: dict[str, dict[str, Any]] = {}

    for rank, doc in enumerate(dense_results, start=1):
        key = doc.get("chunk_id") or f"{doc.get('file_path')}:{doc.get('start_line')}"
        scores[key] = scores.get(key, 0.0) + 1.0 / (k + rank)
        items.setdefault(key, doc)

    for rank, doc in enumerate(bm25_results, start=1):
        key = doc.get("chunk_id") or f"{doc.get('file_path')}:{doc.get('start_line')}"
        scores[key] = scores.get(key, 0.0) + 1.0 / (k + rank)
        items.setdefault(key, doc)

    ranked_keys = sorted(scores.keys(), key=lambda x: scores[x], reverse=True)
    fused: list[dict[str, Any]] = []
    for key in ranked_keys[:top_n]:
        entry = dict(items[key])
        entry["rrf_score"] = round(scores[key], 5)
        fused.append(entry)
    return fused


async def _expand_graph_context(
    neo4j_driver: AsyncDriver,
    repo_id: str,
    chunks: list[dict[str, Any]],
    database: str | None = None,
) -> list[str]:
    """Expand retrieved files and symbols into 1-hop Neo4j structural relationships."""
    if not chunks:
        return []

    repo_ids = get_candidate_repo_ids(repo_id)
    file_paths = list({c.get("file_path") for c in chunks if c.get("file_path")})
    symbol_names = list({c.get("symbol_name") for c in chunks if c.get("symbol_name")})
    kwargs = {"database": database} if database else {}

    cypher = """
    MATCH (a)-[r:CALLS|IMPORTS|DEFINES|INHERITS]->(b)
    WHERE a.repo_id IN $repo_ids AND b.repo_id IN $repo_ids
      AND (
        a.file_path IN $files OR a.path IN $files OR a.name IN $syms
        OR b.file_path IN $files OR b.path IN $files OR b.name IN $syms
      )
      AND NOT a:CodeChunk AND NOT b:CodeChunk
    RETURN coalesce(a.name, a.path, a.id) AS src,
           coalesce(a.file_path, a.path, "") AS src_file,
           type(r) AS rel,
           coalesce(b.name, b.path, b.id) AS dst,
           coalesce(b.file_path, b.path, "") AS dst_file
    LIMIT 30
    """

    relations: list[str] = []
    try:
        async with neo4j_driver.session(**kwargs) as session:
            res = await session.run(
                cypher,
                {"repo_ids": repo_ids, "files": file_paths, "syms": symbol_names},
            )
            async for rec in res:
                line = f"{rec['src']} ({rec['src_file']}) -[{rec['rel']}]-> {rec['dst']} ({rec['dst_file']})"
                if line not in relations:
                    relations.append(line)
    except Exception as exc:
        logger.warning("Neo4j context expansion failed: %s", exc)

    return relations


async def hybrid_retrieve(
    qdrant_client: AsyncQdrantClient,
    neo4j_driver: AsyncDriver,
    repo_id: str,
    query: str,
    top_k: int = 8,
    database: str | None = None,
) -> dict[str, Any]:
    """Execute Qdrant + BM25 + Neo4j hybrid retrieval and assemble LLM context."""
    # Ensure BM25 index is warm; lazily hydrate from Neo4j CodeChunk nodes if needed
    if not has_bm25_index(repo_id):
        try:
            persisted_chunks = await query_repo_chunks(neo4j_driver, repo_id, database=database)
            if persisted_chunks:
                build_bm25_index(repo_id, persisted_chunks)
        except Exception as exc:
            logger.warning("Lazy BM25 hydration from Neo4j failed: %s", exc)

    dense_task = search_chunks(qdrant_client, repo_id, query, limit=top_k * 2)
    bm25_results = search_bm25(repo_id, query, limit=top_k * 2)
    dense_results = await dense_task

    fused_chunks = reciprocal_rank_fusion(dense_results, bm25_results, top_n=top_k)

    # Last-resort Neo4j fallback if both Qdrant & BM25 returned nothing for a repository
    if not fused_chunks:
        try:
            fallback_chunks = await query_repo_chunks(neo4j_driver, repo_id, limit=top_k, database=database)
            fused_chunks = [
                {
                    "chunk_id": c.chunk_id,
                    "file_path": c.file_path,
                    "symbol_name": c.symbol_name or "",
                    "kind": c.kind,
                    "start_line": c.start_line,
                    "end_line": c.end_line,
                    "content": c.content,
                    "context": c.context or "",
                    "rrf_score": 0.0,
                }
                for c in fallback_chunks
            ]
        except Exception:
            pass

    graph_relations = await _expand_graph_context(
        neo4j_driver, repo_id, fused_chunks, database=database
    )

    context_blocks: list[str] = []
    for idx, ch in enumerate(fused_chunks, start=1):
        header = (
            f"[{idx}] {ch.get('file_path', 'unknown')} "
            f"(lines {ch.get('start_line', 1)}-{ch.get('end_line', 1)}, "
            f"{ch.get('kind', 'code')} {ch.get('symbol_name') or ''})"
        )
        context_blocks.append(f"{header}\n```code\n{ch.get('content', '')}\n```")

    graph_context_text = "\n".join(f"- {r}" for r in graph_relations)
    full_context = "\n\n".join(context_blocks)
    if graph_context_text:
        full_context += f"\n\n### Knowledge Graph Relationships\n{graph_context_text}"

    return {
        "chunks": fused_chunks,
        "graph_context": graph_relations,
        "context": full_context,
        "retrieval_stats": {
            "dense_hits": len(dense_results),
            "bm25_hits": len(bm25_results),
            "fused_chunks": len(fused_chunks),
            "graph_edges": len(graph_relations),
        },
    }
