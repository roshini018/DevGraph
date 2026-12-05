"""Pure-Python Okapi BM25 lexical index with code-aware tokenization and disk persistence."""

from collections import Counter
import hashlib
import json
import logging
import math
from pathlib import Path
import re
from typing import Any

from app.models import CodeChunk

logger = logging.getLogger(__name__)

_DATA_DIR = Path(__file__).resolve().parent / "data" / "bm25"
_INDEX_CACHE: dict[str, dict[str, Any]] = {}
_TOKEN_RE = re.compile(r"[a-zA-Z0-9_]+")
_CAMEL_RE = re.compile(r"([a-z0-9])([A-Z])")


def tokenize_code(text: str) -> list[str]:
    """Tokenize source code splitting camelCase, snake_case, and path segments."""
    tokens: list[str] = []
    for raw in _TOKEN_RE.findall(text or ""):
        low = raw.lower()
        tokens.append(low)
        camel = _CAMEL_RE.sub(r"\1 \2", raw).lower()
        for part in re.split(r"[\s_]+", camel):
            if len(part) >= 2 and part != low:
                tokens.append(part)
    return tokens


def _cache_file_for_repo(repo_id: str) -> Path:
    clean = repo_id.strip().lower()
    slug = hashlib.sha1(clean.encode("utf-8")).hexdigest()[:16]
    return _DATA_DIR / f"{slug}.json"


def build_bm25_index(repo_id: str, chunks: list[CodeChunk]) -> int:
    """Build and persist an Okapi BM25 index for a repository's CodeChunks."""
    clean = repo_id.strip().lower()
    docs: list[dict[str, Any]] = []
    df: Counter[str] = Counter()
    total_len = 0

    for chunk in chunks:
        searchable = f"{chunk.file_path} {chunk.symbol_name or ''} {chunk.kind} {chunk.content}"
        toks = tokenize_code(searchable)
        tf = Counter(toks)
        total_len += len(toks)
        for term in tf:
            df[term] += 1
        docs.append(
            {
                "chunk_id": chunk.chunk_id,
                "file_path": chunk.file_path,
                "symbol_name": chunk.symbol_name or "",
                "kind": chunk.kind,
                "start_line": chunk.start_line,
                "end_line": chunk.end_line,
                "content": chunk.content[:4000],
                "context": chunk.context or "",
                "len": len(toks),
                "tf": dict(tf),
            }
        )

    n_docs = len(docs)
    avgdl = (total_len / n_docs) if n_docs else 1.0
    index_data = {
        "repo_id": clean,
        "n_docs": n_docs,
        "avgdl": avgdl,
        "df": dict(df),
        "docs": docs,
    }
    _INDEX_CACHE[clean] = index_data

    try:
        _DATA_DIR.mkdir(parents=True, exist_ok=True)
        _cache_file_for_repo(clean).write_text(json.dumps(index_data), encoding="utf-8")
    except Exception as exc:
        logger.warning("Could not persist BM25 cache for %s: %s", clean, exc)

    return n_docs


def _load_index(repo_id: str) -> dict[str, Any] | None:
    clean = repo_id.strip().lower()
    if clean in _INDEX_CACHE:
        return _INDEX_CACHE[clean]

    cache_path = _cache_file_for_repo(clean)
    if cache_path.is_file():
        try:
            data = json.loads(cache_path.read_text(encoding="utf-8"))
            _INDEX_CACHE[clean] = data
            return data
        except Exception as exc:
            logger.warning("Failed to load BM25 disk cache for %s: %s", clean, exc)
    return None


def has_bm25_index(repo_id: str) -> bool:
    """Return True if a BM25 index is available in memory or on disk."""
    data = _load_index(repo_id)
    return bool(data and data.get("n_docs", 0) > 0)


def search_bm25(
    repo_id: str,
    query: str,
    limit: int = 10,
    k1: float = 1.5,
    b: float = 0.75,
) -> list[dict[str, Any]]:
    """Score and rank CodeChunks using Okapi BM25."""
    data = _load_index(repo_id)
    if not data or data.get("n_docs", 0) == 0:
        return []

    q_tokens = tokenize_code(query)
    if not q_tokens:
        return []

    n_docs = data["n_docs"]
    avgdl = data["avgdl"] or 1.0
    df = data["df"]
    scored: list[tuple[float, dict[str, Any]]] = []

    for doc in data["docs"]:
        tf_map = doc["tf"]
        doc_len = doc["len"] or 1
        score = 0.0
        for term in q_tokens:
            freq = tf_map.get(term, 0)
            if freq <= 0:
                continue
            term_df = df.get(term, 0)
            idf = math.log(1.0 + (n_docs - term_df + 0.5) / (term_df + 0.5))
            denom = freq + k1 * (1.0 - b + b * (doc_len / avgdl))
            score += idf * (freq * (k1 + 1.0) / denom)
        if score > 0:
            scored.append((score, doc))

    scored.sort(key=lambda item: item[0], reverse=True)
    return [
        {
            "score": float(round(score, 4)),
            "chunk_id": doc["chunk_id"],
            "file_path": doc["file_path"],
            "symbol_name": doc["symbol_name"],
            "kind": doc["kind"],
            "start_line": doc["start_line"],
            "end_line": doc["end_line"],
            "content": doc["content"],
            "context": doc.get("context", ""),
        }
        for score, doc in scored[:limit]
    ]


def clear_bm25_index(repo_id: str) -> None:
    """Remove BM25 index from memory and disk."""
    clean = repo_id.strip().lower()
    _INDEX_CACHE.pop(clean, None)
    cache_path = _cache_file_for_repo(clean)
    if cache_path.is_file():
        try:
            cache_path.unlink()
        except Exception:
            pass
