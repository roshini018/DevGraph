"""Qdrant Cloud vector storage, dense embeddings, and semantic retrieval for DevGraph."""

import hashlib
import logging
import math
import re
import uuid
from typing import Any

import httpx
from qdrant_client import AsyncQdrantClient
from qdrant_client.http.models import (
    Distance,
    FieldCondition,
    Filter,
    MatchValue,
    PayloadSchemaType,
    PointStruct,
    VectorParams,
)

from app.config import get_settings
from app.models import CodeChunk

logger = logging.getLogger(__name__)

COLLECTION_NAME = "devgraph_chunks"
VECTOR_DIM = 384

# Circuit breaker: avoid repeated 429 timeouts if OpenAI credits are exhausted
_OPENAI_EMBED_DISABLED = False
_TOKEN_RE = re.compile(r"[a-zA-Z0-9_]+")
_CAMEL_RE = re.compile(r"([a-z0-9])([A-Z])")


def _tokenize_for_projection(text: str) -> list[str]:
    """Code-aware tokenizer splitting snake_case and camelCase identifiers."""
    tokens: list[str] = []
    for raw in _TOKEN_RE.findall(text or ""):
        lowered = raw.lower()
        tokens.append(lowered)
        camel_split = _CAMEL_RE.sub(r"\1 \2", raw).lower()
        for part in re.split(r"[\s_]+", camel_split):
            if len(part) >= 2 and part != lowered:
                tokens.append(part)
    return tokens


def deterministic_projection_embedding(text: str, dim: int = VECTOR_DIM) -> list[float]:
    """Deterministic L2-normalized sparse-hashed projection embedding (fallback when OpenAI is unavailable)."""
    vec = [0.0] * dim
    tokens = _tokenize_for_projection(text)
    if not tokens:
        vec[0] = 1.0
        return vec

    for i, tok in enumerate(tokens):
        features = [tok]
        if i + 1 < len(tokens):
            features.append(f"{tok}_{tokens[i + 1]}")
        for feat in features:
            digest = hashlib.blake2b(feat.encode("utf-8"), digest_size=8).digest()
            h = int.from_bytes(digest, "little")
            idx = h % dim
            sign = 1.0 if ((h >> 16) & 1) == 0 else -1.0
            weight = 1.0 if feat == tok else 0.7
            vec[idx] += sign * weight

    norm = math.sqrt(sum(v * v for v in vec))
    if norm > 0:
        vec = [v / norm for v in vec]
    return vec


async def generate_embeddings_batch(texts: list[str]) -> list[list[float]]:
    """Generate embeddings using OpenAI text-embedding-3-small, falling back cleanly on quota/network errors."""
    global _OPENAI_EMBED_DISABLED
    if not texts:
        return []

    settings = get_settings()
    openai_key = getattr(settings, "OPENAI_API_KEY", None)
    key_val = (
        openai_key.get_secret_value()
        if hasattr(openai_key, "get_secret_value")
        else (str(openai_key) if openai_key else "")
    )

    if not _OPENAI_EMBED_DISABLED and key_val.startswith("sk-"):
        try:
            async with httpx.AsyncClient(timeout=15.0) as http:
                resp = await http.post(
                    "https://api.openai.com/v1/embeddings",
                    headers={"Authorization": f"Bearer {key_val}"},
                    json={
                        "model": "text-embedding-3-small",
                        "dimensions": VECTOR_DIM,
                        "input": [t[:8000] for t in texts],
                    },
                )
            if resp.status_code == 200:
                data = resp.json().get("data", [])
                ordered = sorted(data, key=lambda x: x.get("index", 0))
                if len(ordered) == len(texts):
                    return [item["embedding"] for item in ordered]
            elif resp.status_code in (401, 402, 403, 429):
                logger.warning(
                    "OpenAI embedding API returned %d; switching to fast deterministic projection.",
                    resp.status_code,
                )
                _OPENAI_EMBED_DISABLED = True
            else:
                logger.warning("OpenAI embedding API error %d: %s", resp.status_code, resp.text[:160])
        except Exception as exc:
            logger.warning("OpenAI embedding request failed (%s); using deterministic projection.", exc)

    return [deterministic_projection_embedding(t) for t in texts]


async def generate_embedding(text: str) -> list[float]:
    """Generate a single embedding vector."""
    res = await generate_embeddings_batch([text])
    return res[0] if res else deterministic_projection_embedding(text)


async def ensure_qdrant_collection(client: AsyncQdrantClient) -> None:
    """Create the Qdrant collection and repo_id payload index if missing."""
    cols_resp = await client.get_collections()
    existing = {c.name for c in getattr(cols_resp, "collections", [])}
    if COLLECTION_NAME not in existing:
        await client.create_collection(
            collection_name=COLLECTION_NAME,
            vectors_config=VectorParams(size=VECTOR_DIM, distance=Distance.COSINE),
        )
    try:
        await client.create_payload_index(
            collection_name=COLLECTION_NAME,
            field_name="repo_id",
            field_schema=PayloadSchemaType.KEYWORD,
        )
    except Exception:
        pass


def _chunk_point_id(repo_id: str, chunk_id: str) -> str:
    """Stable UUID derived from repo_id + chunk_id for idempotent Qdrant upserts."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"{repo_id}:{chunk_id}"))


async def upsert_chunks(
    client: AsyncQdrantClient,
    repo_id: str,
    chunks: list[CodeChunk],
    batch_size: int = 32,
) -> int:
    """Embed and upsert CodeChunks into Qdrant Cloud under repo_id."""
    if not chunks:
        return 0

    clean_repo_id = repo_id.strip().lower()
    await ensure_qdrant_collection(client)

    total_upserted = 0
    for start in range(0, len(chunks), batch_size):
        batch = chunks[start : start + batch_size]
        texts = [
            f"{c.file_path} {c.symbol_name or ''} ({c.kind})\n{c.content}"
            for c in batch
        ]
        vectors = await generate_embeddings_batch(texts)

        points = [
            PointStruct(
                id=_chunk_point_id(clean_repo_id, chunk.chunk_id),
                vector=vec,
                payload={
                    "repo_id": clean_repo_id,
                    "chunk_id": chunk.chunk_id,
                    "file_path": chunk.file_path,
                    "symbol_name": chunk.symbol_name or "",
                    "kind": chunk.kind,
                    "language": chunk.language,
                    "start_line": chunk.start_line,
                    "end_line": chunk.end_line,
                    "content": chunk.content[:4000],
                    "context": chunk.context or "",
                },
            )
            for chunk, vec in zip(batch, vectors)
        ]
        await client.upsert(collection_name=COLLECTION_NAME, points=points)
        total_upserted += len(points)

    return total_upserted


async def search_chunks(
    client: AsyncQdrantClient,
    repo_id: str,
    query: str,
    limit: int = 10,
) -> list[dict[str, Any]]:
    """Dense vector search over code chunks for a given repository."""
    clean_repo_id = repo_id.strip().lower()
    query_vec = await generate_embedding(query)

    query_filter = Filter(
        must=[
            FieldCondition(
                key="repo_id",
                match=MatchValue(value=clean_repo_id),
            )
        ]
    )

    try:
        if hasattr(client, "query_points"):
            res = await client.query_points(
                collection_name=COLLECTION_NAME,
                query=query_vec,
                query_filter=query_filter,
                limit=limit,
                with_payload=True,
            )
            results = getattr(res, "points", res)
        elif hasattr(client, "search"):
            results = await client.search(
                collection_name=COLLECTION_NAME,
                query_vector=query_vec,
                query_filter=query_filter,
                limit=limit,
                with_payload=True,
            )
        else:
            results = []

        matches = []
        for r in results:
            p = r.payload or {}
            matches.append(
                {
                    "score": float(r.score),
                    "chunk_id": p.get("chunk_id", str(r.id)),
                    "file_path": p.get("file_path", ""),
                    "symbol_name": p.get("symbol_name", ""),
                    "kind": p.get("kind", ""),
                    "start_line": p.get("start_line", 1),
                    "end_line": p.get("end_line", 1),
                    "content": p.get("content", ""),
                    "context": p.get("context", ""),
                }
            )
        return matches
    except Exception as exc:
        logger.warning("Qdrant vector search failed: %s", exc)
        return []


async def delete_repo_chunks(client: AsyncQdrantClient, repo_id: str) -> None:
    """Delete all vector points belonging to a repository (used during clean re-indexing)."""
    clean_repo_id = repo_id.strip().lower()
    try:
        await ensure_qdrant_collection(client)
        await client.delete(
            collection_name=COLLECTION_NAME,
            points_selector=Filter(
                must=[
                    FieldCondition(
                        key="repo_id",
                        match=MatchValue(value=clean_repo_id),
                    )
                ]
            ),
        )
    except Exception as exc:
        logger.warning("Failed to delete Qdrant chunks for %s: %s", clean_repo_id, exc)
