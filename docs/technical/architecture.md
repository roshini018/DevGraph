# System architecture and modules

The React application uses React Router for separate repository and workspace routes, Zustand for workspace and session-related UI state, and same-origin HTTP calls to FastAPI. The Vite proxy provides local routing. FastAPI uses GitHub for repository metadata and pinned source, Neo4j for structural queries, Qdrant and BM25 for indexed retrieval, and the configured external provider for text generation. The [system diagram](../../README.md#system-architecture) shows these data flows.

## Implemented surfaces

| Surface | Behavior |
| --- | --- |
| Connect and repository overview | GitHub OAuth or public URL registration, authorization checks, indexing status, repository selection |
| Code and graph workspace | File tree and source, architecture grouped by module, file and symbol dependency views, filtering and selection, node details, and source navigation |
| Search and connections | Neo4j symbol and file matches plus BM25 snippets. Separate graph connection and repository-level target impact views. |
| Repository assistant | Hybrid retrieval, response generation or grounded fallback, and indexed citations |
| PR workspace | GitHub list and details, paged changed files, diff viewer, changed symbols, merge-base compatibility, impact paths, and location-validated model findings |

## Source map

| Module | Responsibility |
| --- | --- |
| [Backend/main.py](../../Backend/main.py) and [config.py](../../Backend/app/config.py) | App startup, settings, TLS trust, OAuth, session cookie, repository registration and GitHub source endpoints |
| [parser.py](../../Backend/app/parser.py), [chunker.py](../../Backend/app/chunker.py), [parse.py](../../Backend/app/routes/parse.py) | Grammar selection, Tree-sitter AST, declaration and import extraction, chunking, and parse endpoints |
| [graph.py](../../Backend/app/graph.py), [neo4j_queries.py](../../Backend/app/neo4j_queries.py), [graph routes](../../Backend/app/routes/graph.py) | Graph ingestion and typed relations, index provenance, graph querying, workspace search and Q&A endpoints |
| [bm25_index.py](../../Backend/app/bm25_index.py), [vector_store.py](../../Backend/app/vector_store.py), [hybrid_rag.py](../../Backend/app/hybrid_rag.py), [agent.py](../../Backend/app/agent.py) | Lexical and vector retrieval, rank fusion, one-hop expansion, generation transport, fallback and Q&A citations |
| [pull_requests.py](../../Backend/app/pull_requests.py), [PR routes](../../Backend/app/routes/pull_requests.py) | GitHub PR client, diff parsing, pinned source fetch, request-scoped source caching, and PR endpoint guards |
| [pr_analysis.py](../../Backend/app/pr_analysis.py), [pr_impact.py](../../Backend/app/pr_impact.py) | Old and new declarations, graph mapping, compatible snapshot checks, and bounded reverse traversal |
| [pr_review.py](../../Backend/app/pr_review.py), [evidence collector](../../Backend/app/pr_review_evidence.py), [review models](../../Backend/app/pr_review_models.py) | Bounded source selection, secret guard, structured model request, result verification, and response contracts |
| [Frontend routes](../../Frontend/src/App.tsx), [workspace](../../Frontend/src/components/workspace), [UI pages](../../Frontend/src/pages/workspace) | Navigation, code, diagrams, assistants, PR review, and responsive panel layout |
| [Frontend APIs](../../Frontend/src/api) | Real backend requests and an explicit sample/development mock path |

Backend dependencies are pinned in [requirements.txt](../../Backend/requirements.txt), except the lower-bound constraint for `rank-bm25`. Frontend dependency declarations and the full resolution are in [package.json](../../Frontend/package.json) and [package-lock.json](../../Frontend/package-lock.json). The project uses a handwritten Python Q&A pipeline and ordinary HTTP provider calls. LangGraph, automated tool execution, multiple reasoning agents, and GitHub App installation tokens are outside the implemented architecture.
