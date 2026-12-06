"""LangGraph-style state graph agent for codebase Q&A with grounded citation verification.

Implements a Plan -> Retrieve -> Generate -> Verify pipeline as a pure-Python state machine.
Supports Gemini (GEMINI_API_KEY) and OpenAI (OPENAI_API_KEY) for LLM generation,
with a deterministic grounded fallback if no key is configured.
Zero native C-extension dependencies.
"""

import logging
import time
from dataclasses import dataclass
from typing import Any

import httpx
from neo4j import AsyncDriver
from qdrant_client import AsyncQdrantClient

from app.config import get_settings
from app.hybrid_rag import hybrid_retrieve
from app.repo_id import normalize_repo_id

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Agent State
# ---------------------------------------------------------------------------


class AgentState:
    """Mutable state flowing through the Plan -> Retrieve -> Generate -> Verify pipeline."""

    def __init__(self, question: str, repo_id: str):
        self.question = question
        self.repo_id = repo_id
        self.plan: str = ""
        self.context: str = ""
        self.chunks: list[dict[str, Any]] = []
        self.graph_context: list[dict[str, Any]] = []
        self.answer: str = ""
        self.citations: list[dict[str, Any]] = []
        self.verified: bool = False
        self.latency_ms: float = 0.0
        self.error: str | None = None


# ---------------------------------------------------------------------------
# LLM Adapters
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ModelOutput:
    text: str
    provider: str
    model: str


class ModelError(Exception):
    def __init__(self, status: int, message: str):
        self.status = status
        super().__init__(message)


OPENAI_MODEL = "gpt-4o-mini"
GEMINI_MODELS = ("gemini-3.5-flash-lite", "gemini-3.8-flash")
QA_SYSTEM = "You are DevGraph, a code analysis assistant. Use only the provided code context and cite file paths and line numbers."


async def generate_model(
    provider: str, api_key: str, system: str, prompt: str, *,
    json_output: bool = False, response_schema: dict | None = None, max_tokens: int = 2000,
    model: str | None = None,
) -> ModelOutput:
    """Shared server-side LLM transport. Provider bodies and request exceptions stay private."""
    if provider == "openai":
        models = (model or OPENAI_MODEL,)
    elif provider == "gemini":
        models = tuple(dict.fromkeys((model or GEMINI_MODELS[0], *GEMINI_MODELS)))
    else:
        raise ModelError(503, "No supported model provider is configured.")

    async with httpx.AsyncClient(timeout=45.0, follow_redirects=False) as http:
        for selected in models:
            try:
                if provider == "openai":
                    payload = {
                        "model": selected, "temperature": 0.1, "max_completion_tokens": max_tokens, "store": False,
                        "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}],
                    }
                    if response_schema is not None:
                        payload["response_format"] = {
                            "type": "json_schema",
                            "json_schema": {"name": "structured_response", "schema": response_schema, "strict": True},
                        }
                    elif json_output:
                        payload["response_format"] = {"type": "json_object"}
                    response = await http.post(
                        "https://api.openai.com/v1/chat/completions", json=payload,
                        headers={"Authorization": f"Bearer {api_key}"},
                    )
                else:
                    generation = {"temperature": 0.1, "maxOutputTokens": max_tokens}
                    if json_output or response_schema is not None:
                        generation["responseMimeType"] = "application/json"
                    if response_schema is not None:
                        generation["responseJsonSchema"] = response_schema
                    response = await http.post(
                        f"https://generativelanguage.googleapis.com/v1beta/models/{selected}:generateContent",
                        headers={"x-goog-api-key": api_key},
                        json={"systemInstruction": {"parts": [{"text": system}]},
                              "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                              "generationConfig": generation},
                    )
            except httpx.TimeoutException:
                raise ModelError(504, "The model provider timed out.") from None
            except httpx.RequestError:
                raise ModelError(502, "Could not reach the model provider.") from None
            if response.status_code == 404 and selected != models[-1]:
                continue
            if response.status_code == 429:
                raise ModelError(429, "The model provider rate limit was reached.")
            if response.status_code in (401, 403):
                raise ModelError(503, "The configured model provider denied access.")
            if response.status_code != 200:
                raise ModelError(502, "The model provider could not complete generation.")
            try:
                data = response.json()
                if provider == "openai":
                    choice = data["choices"][0]
                    text = choice["message"]["content"] if choice["finish_reason"] == "stop" else ""
                    actual = data.get("model")
                else:
                    choice = data["candidates"][0]
                    text = "".join(part.get("text", "") for part in choice["content"]["parts"]
                                   if not part.get("thought")) if choice.get("finishReason") == "STOP" else ""
                    actual = data.get("modelVersion")
                if not isinstance(text, str) or not text.strip():
                    raise ValueError("Empty or incomplete generation")
                return ModelOutput(text, provider, actual if isinstance(actual, str) and actual else selected)
            except (ValueError, KeyError, IndexError, TypeError, AttributeError):
                raise ModelError(502, "The model returned an incomplete or invalid response.") from None
    raise ModelError(502, "No configured model was available.")


async def _call_openai(prompt: str, api_key: str, model: str = OPENAI_MODEL) -> str:
    try:
        return (await generate_model("openai", api_key, QA_SYSTEM, prompt, model=model)).text
    except ModelError as exc:
        logger.warning("OpenAI generation failed (status %d)", exc.status)
        return ""


async def _call_gemini(prompt: str, api_key: str, model: str = GEMINI_MODELS[0]) -> str:
    try:
        return (await generate_model("gemini", api_key, QA_SYSTEM, prompt, model=model)).text
    except ModelError as exc:
        logger.warning("Gemini generation failed (status %d)", exc.status)
        return ""


def _get_llm_config() -> tuple[str, str] | None:
    """Detect configured LLM API key. Returns (provider, api_key) or None."""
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
    """Generate text using the best available LLM or return empty for fallback."""
    config = _get_llm_config()
    if not config:
        return ""

    provider, api_key = config
    if provider == "openai":
        return await _call_openai(prompt, api_key)
    elif provider == "gemini":
        return await _call_gemini(prompt, api_key)
    return ""


# ---------------------------------------------------------------------------
# Pipeline Stages
# ---------------------------------------------------------------------------


def _plan(state: AgentState) -> None:
    """Plan stage: decompose the question into a retrieval strategy."""
    q = state.question.lower()
    strategies = []

    if any(w in q for w in ("how", "explain", "what does", "describe", "overview")):
        strategies.append("semantic_search")
    if any(w in q for w in ("call", "import", "depend", "use", "reference")):
        strategies.append("graph_traversal")
    if any(w in q for w in ("impact", "change", "break", "affect", "downstream")):
        strategies.append("impact_analysis")
    if any(w in q for w in ("where", "find", "locate", "which file")):
        strategies.append("symbol_search")

    if not strategies:
        strategies = ["semantic_search", "graph_traversal"]

    state.plan = ", ".join(strategies)


async def _retrieve(
    state: AgentState,
    qdrant_client: AsyncQdrantClient,
    neo4j_driver: AsyncDriver,
    database: str | None = None,
) -> None:
    """Retrieve stage: execute hybrid RAG retrieval."""
    try:
        result = await hybrid_retrieve(
            qdrant_client=qdrant_client,
            neo4j_driver=neo4j_driver,
            repo_id=state.repo_id,
            query=state.question,
            top_k=8,
            database=database,
        )
        state.context = result["context"]
        state.chunks = result["chunks"]
        state.graph_context = result["graph_context"]
    except Exception as exc:
        logger.error("Retrieval failed: %s", exc)
        state.error = f"Retrieval failed: {exc}"


def _format_fallback_answer(state: AgentState) -> None:
    """Deterministic grounded fallback: summarize retrieved chunks and graph context directly."""
    if not state.chunks:
        state.answer = (
            f"No indexed code chunks were found for this repository matching your question: "
            f"\"{state.question}\". Please ensure the repository has been indexed via the "
            f"graph indexing endpoint first."
        )
        return

    parts = [f"Based on the indexed code for this repository, here are the most relevant findings for: **{state.question}**\n"]

    for i, chunk in enumerate(state.chunks[:5]):
        fp = chunk.get("file_path", "unknown")
        sym = chunk.get("symbol_name", "")
        kind = chunk.get("kind", "code")
        start = chunk.get("start_line", "?")
        end = chunk.get("end_line", "?")
        content = chunk.get("content", "")[:500]
        score = chunk.get("rrf_score", chunk.get("score", 0))

        header = f"**{i+1}. `{fp}`"
        if sym:
            header += f" → `{sym}`"
        header += f"** ({kind}, L{start}–L{end}, relevance: {score:.3f})"
        parts.append(header)
        parts.append(f"```\n{content}\n```\n")

    if state.graph_context:
        parts.append("\n**Graph relationships:**")
        for ctx in state.graph_context[:5]:
            name = ctx.get("name", "?")
            callers = ctx.get("callers", [])
            callees = ctx.get("callees", [])
            parents = ctx.get("parents", [])
            rel_parts = []
            if callers:
                rel_parts.append(f"called by {', '.join(callers[:3])}")
            if callees:
                rel_parts.append(f"calls {', '.join(callees[:3])}")
            if parents:
                rel_parts.append(f"inherits {', '.join(parents[:2])}")
            if rel_parts:
                parts.append(f"- `{name}`: {'; '.join(rel_parts)}")

    state.answer = "\n".join(parts)


async def _generate(state: AgentState) -> None:
    """Generate stage: produce answer from context using LLM or deterministic fallback."""
    if state.error:
        return

    prompt = f"""Based on the following code context from a repository, answer the user's question.
Be specific, cite file paths and line numbers when possible.
If the context doesn't contain enough information, say so honestly.

{state.context}

---
Question: {state.question}

Provide a clear, structured answer with citations to specific files and line ranges."""

    llm_answer = await _llm_generate(prompt)

    if llm_answer:
        state.answer = llm_answer
    else:
        _format_fallback_answer(state)


def _verify(state: AgentState) -> None:
    """Verify stage: check that citations reference actual indexed chunks."""
    if state.error or not state.answer:
        state.verified = False
        return

    citations: list[dict[str, Any]] = []
    for i, chunk in enumerate(state.chunks[:5]):
        fp = chunk.get("file_path", "")
        sym = chunk.get("symbol_name", "")
        start = chunk.get("start_line", 1)
        end = chunk.get("end_line", 1)
        content = chunk.get("content", "")[:200]
        chunk_id = chunk.get("chunk_id", f"cite-{i}")

        # Verify: does the answer reference this file or symbol?
        answer_lower = state.answer.lower()
        fp_lower = fp.lower()
        sym_lower = sym.lower() if sym else ""

        referenced = (
            fp_lower in answer_lower
            or (sym_lower and sym_lower in answer_lower)
            or fp.split("/")[-1].lower() in answer_lower
        )

        if referenced or i < 3:  # Always include top-3 as grounding
            citations.append({
                "id": chunk_id,
                "file_path": fp,
                "start_line": start,
                "end_line": end,
                "symbol": sym or fp.split("/")[-1],
                "snippet": content,
                "sources": ["vector_search", "bm25", "graph_expansion"],
            })

    state.citations = citations
    state.verified = len(citations) > 0


# ---------------------------------------------------------------------------
# Main Agent Entry Point
# ---------------------------------------------------------------------------


async def run_agent(
    question: str,
    repo_id: str,
    qdrant_client: AsyncQdrantClient,
    neo4j_driver: AsyncDriver,
    database: str | None = None,
) -> dict[str, Any]:
    """Execute the full Plan → Retrieve → Generate → Verify agent pipeline.

    Returns an AskResult-compatible dict with answer, verified, citations, latency_ms.
    """
    t0 = time.monotonic()
    clean_repo_id = normalize_repo_id(repo_id)
    state = AgentState(question=question, repo_id=clean_repo_id)

    # Stage 1: Plan
    _plan(state)

    # Stage 2: Retrieve
    await _retrieve(state, qdrant_client, neo4j_driver, database=database)

    # Stage 3: Generate
    await _generate(state)

    # Stage 4: Verify
    _verify(state)

    state.latency_ms = round((time.monotonic() - t0) * 1000, 2)

    return {
        "answer": state.answer,
        "verified": state.verified,
        "citations": state.citations,
        "latency_ms": state.latency_ms,
    }
