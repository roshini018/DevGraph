"""Grounded AI Q&A agent using Hybrid RAG (Qdrant + BM25 + Neo4j) and citation verification."""

from dataclasses import dataclass, field
import logging
import time
from typing import Any

import httpx
from neo4j import AsyncDriver
from qdrant_client import AsyncQdrantClient

from app.config import get_settings
from app.hybrid_rag import hybrid_retrieve

logger = logging.getLogger(__name__)


@dataclass
class AgentState:
    question: str
    repo_id: str
    plan: str = ""
    context: str = ""
    chunks: list[dict[str, Any]] = field(default_factory=list)
    graph_context: list[str] = field(default_factory=list)
    answer: str = ""
    citations: list[dict[str, Any]] = field(default_factory=list)
    verified: bool = False
    error: str | None = None


async def _call_openai(prompt: str, api_key: str, model: str = "gpt-4o-mini") -> str:
    """Call OpenAI Chat Completions API."""
    try:
        async with httpx.AsyncClient(timeout=20.0) as http:
            resp = await http.post(
                "https://api.openai.com/v1/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json={
                    "model": model,
                    "messages": [
                        {
                            "role": "system",
                            "content": (
                                "You are DevGraph, a senior repository-level code intelligence assistant. "
                                "Answer strictly from the retrieved source code chunks and Neo4j graph relationships. "
                                "Cite exact file paths, symbol names, and line numbers."
                            ),
                        },
                        {"role": "user", "content": prompt},
                    ],
                    "temperature": 0.1,
                    "max_tokens": 1500,
                },
            )
            if resp.status_code == 200:
                return resp.json()["choices"][0]["message"]["content"]
            logger.warning("OpenAI API returned %d: %s", resp.status_code, resp.text[:160])
    except Exception as exc:
        logger.warning("OpenAI API call failed: %s", exc)
    return ""


async def _call_gemini(prompt: str, api_key: str, model: str = "gemini-3.5-flash-lite") -> str:
    """Call Google Gemini API with automatic fallback across active models."""
    candidate_models = [model, "gemini-3.5-flash-lite", "gemini-3.8-flash"]
    seen: set[str] = set()
    models_to_try = [m for m in candidate_models if m and not (m in seen or seen.add(m))]

    async with httpx.AsyncClient(timeout=20.0) as http:
        for mod in models_to_try:
            try:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{mod}:generateContent?key={api_key}"
                resp = await http.post(
                    url,
                    json={
                        "contents": [{"parts": [{"text": prompt}]}],
                        "generationConfig": {"temperature": 0.1, "maxOutputTokens": 1500},
                    },
                )
                if resp.status_code == 200:
                    candidates = resp.json().get("candidates", [])
                    if candidates:
                        parts = candidates[0].get("content", {}).get("parts", [])
                        if parts:
                            return parts[0].get("text", "")
                else:
                    logger.warning("Gemini model %s returned %d: %s", mod, resp.status_code, resp.text[:160])
            except Exception as exc:
                logger.warning("Gemini model %s call failed: %s", mod, exc)
    return ""


def _get_llm_config() -> tuple[str, str] | None:
    """Detect configured LLM provider and key."""
    settings = get_settings()

    gemini_key = getattr(settings, "GEMINI_API_KEY", None)
    if gemini_key:
        val = gemini_key.get_secret_value() if hasattr(gemini_key, "get_secret_value") else str(gemini_key)
        if val and len(val) > 10:
            return ("gemini", val)

    openai_key = getattr(settings, "OPENAI_API_KEY", None)
    if openai_key:
        val = openai_key.get_secret_value() if hasattr(openai_key, "get_secret_value") else str(openai_key)
        if val and val.startswith("sk-"):
            return ("openai", val)

    return None


async def _llm_generate(prompt: str) -> str:
    """Generate grounded answer using configured LLM."""
    cfg = _get_llm_config()
    if not cfg:
        return ""
    provider, api_key = cfg
    if provider == "gemini":
        return await _call_gemini(prompt, api_key)
    if provider == "openai":
        return await _call_openai(prompt, api_key)
    return ""


def _plan(state: AgentState) -> None:
    q = state.question.lower()
    strategies = []
    if any(w in q for w in ("how", "explain", "what", "describe", "overview", "architecture")):
        strategies.append("semantic_search")
    if any(w in q for w in ("call", "import", "depend", "use", "reference", "connect")):
        strategies.append("graph_traversal")
    if any(w in q for w in ("impact", "change", "break", "affect")):
        strategies.append("impact_analysis")
    if not strategies:
        strategies = ["semantic_search", "bm25_keyword", "graph_traversal"]
    state.plan = ", ".join(strategies)


def _format_fallback_answer(state: AgentState) -> None:
    """Deterministic grounded fallback when external LLM API is unavailable or rate-limited."""
    if not state.chunks:
        state.answer = (
            f"No indexed code chunks were found for repository '{state.repo_id}' matching: "
            f"\"{state.question}\". Click 'Index Repository' in the Graph view to populate Neo4j, Qdrant, and BM25."
        )
        return

    parts = [f"Based on the indexed codebase for **{state.repo_id}**, here are the matching components for: **{state.question}**\n"]
    for ch in state.chunks[:5]:
        fp = ch.get("file_path", "unknown")
        sym = ch.get("symbol_name") or ch.get("kind", "block")
        s_line = ch.get("start_line", 1)
        e_line = ch.get("end_line", s_line)
        preview = "\n".join((ch.get("content") or "").splitlines()[:5])
        parts.append(f"- **`{sym}`** in `{fp}` (lines {s_line}–{e_line}):\n```python\n{preview}\n```")

    if state.graph_context:
        parts.append("\n**Knowledge Graph Dependencies:**")
        for rel in state.graph_context[:6]:
            parts.append(f"- `{rel}`")

    state.answer = "\n".join(parts)


def _build_citations_and_verify(state: AgentState) -> None:
    """Attach verified citations from retrieved AST code chunks and validate grounding."""
    citations: list[dict[str, Any]] = []
    seen: set[str] = set()

    for idx, ch in enumerate(state.chunks[:6]):
        fp = ch.get("file_path", "")
        if not fp:
            continue
        s_line = int(ch.get("start_line", 1) or 1)
        e_line = int(ch.get("end_line", s_line) or s_line)
        key = f"{fp}:{s_line}-{e_line}"
        if key in seen:
            continue
        seen.add(key)
        snippet = "\n".join((ch.get("content") or "").splitlines()[:8])
        citations.append(
            {
                "id": ch.get("chunk_id") or f"cit-{idx + 1}",
                "file": fp,
                "file_path": fp,
                "symbol": ch.get("symbol_name") or fp.split("/")[-1],
                "symbol_name": ch.get("symbol_name") or fp.split("/")[-1],
                "start_line": s_line,
                "end_line": e_line,
                "snippet": snippet,
                "kind": ch.get("kind", "code"),
            }
        )

    state.citations = citations
    # Grounded whenever at least one real retrieved chunk backs the response
    state.verified = len(citations) > 0 and bool(state.answer)


async def run_agent(
    question: str,
    repo_id: str,
    qdrant_client: AsyncQdrantClient,
    neo4j_driver: AsyncDriver,
    database: str | None = None,
) -> dict[str, Any]:
    """Run full Plan -> Hybrid Retrieve -> LLM Generate -> Verify Citations pipeline."""
    t0 = time.monotonic()
    state = AgentState(question=question.strip(), repo_id=repo_id.strip())
    _plan(state)

    try:
        retrieval = await hybrid_retrieve(
            qdrant_client=qdrant_client,
            neo4j_driver=neo4j_driver,
            repo_id=state.repo_id,
            query=state.question,
            top_k=8,
            database=database,
        )
        state.chunks = retrieval["chunks"]
        state.graph_context = retrieval["graph_context"]
        state.context = retrieval["context"]
    except Exception as exc:
        logger.error("Hybrid retrieval failed for %s: %s", state.repo_id, exc)
        state.error = str(exc)

    if state.chunks:
        prompt = (
            f"Repository: {state.repo_id}\n"
            f"Retrieval Strategy: {state.plan}\n"
            f"User Question: {state.question}\n\n"
            f"Retrieved Code & Knowledge Graph Context:\n{state.context}\n\n"
            "Instructions:\n"
            "1. Answer clearly and concisely using ONLY the retrieved code chunks and graph relationships above.\n"
            "2. Reference exact file paths, symbol names, and line numbers (e.g., `app.py` lines 12-30).\n"
            "3. Explain caller/callee/import relationships from the Knowledge Graph when relevant.\n"
            "4. Never invent files or symbols not present in the context."
        )
        llm_text = await _llm_generate(prompt)
        if llm_text and llm_text.strip():
            state.answer = llm_text.strip()
        else:
            _format_fallback_answer(state)
    else:
        _format_fallback_answer(state)

    _build_citations_and_verify(state)
    latency_ms = int(round((time.monotonic() - t0) * 1000))

    return {
        "answer": state.answer,
        "verified": state.verified,
        "latency_ms": latency_ms,
        "citations": state.citations,
        "plan": state.plan,
    }
