# DevGraph

DevGraph is a code intelligence workspace for GitHub repositories. It builds a source dependency graph, answers repository questions with retrieved code excerpts, and analyzes pull requests against a recorded Git revision.

## Problem and contributions

A pull request can change a callable in one file while leaving callers elsewhere untouched. A diff alone rarely shows those relationships, and an AI finding is hard to review if its quotation or dependency path cannot be checked. DevGraph combines source parsing, a commit-aware graph, and revision-bound evidence so reviewers can inspect the implementation behind a proposed finding.

- **Repository exploration** includes architecture diagrams, symbol and file dependency views, source navigation, search, and repository-level impact and connection views.
- **Hybrid repository Q&A** combines lexical and vector retrieval with nearby graph context and exposes the indexed excerpts used for grounding.
- **Pull request analysis** reads GitHub metadata and patches, detects changed declarations from source, and traces baseline dependents when the index matches the PR merge base.
- **Evidence-backed AI Review** asks a configured provider for structured proposals, independently resolves source quotations, and verifies diff anchors and cited dependency paths before displaying findings.

## Stack and supported source

| Layer | Implementation |
| --- | --- |
| Web | React, TypeScript, Vite, Tailwind CSS, Zustand, React Router |
| Visualization | React Flow, Dagre layout, Mermaid architecture diagrams |
| API | Python, FastAPI, Pydantic, HTTPX |
| Parsing | Tree-sitter grammars for Python, JavaScript and JSX, TypeScript and TSX |
| Storage | Neo4j, Qdrant, local BM25 and repository registry JSON |
| Providers | GitHub REST and OAuth, Gemini or OpenAI generation, optional OpenAI embeddings |
| Testing | pytest and Vitest |

Default batch and graph indexing targets `.py`, `.js`, `.jsx`, `.ts`, and `.tsx`. The parser also recognizes `.pyi`, `.pyw`, `.mjs`, `.cjs`, `.mts`, and `.cts` when selected. Source browsing covers more file types than symbol extraction.

## System architecture

```mermaid
flowchart LR
    Browser["React workspace"] --> API["FastAPI"]
    API <--> GitHub["GitHub REST and OAuth"]
    GitHub --> Parser["Tree-sitter parser and chunker"]
    Parser --> Graph[("Neo4j knowledge graph")]
    Parser --> BM[("Local BM25")]
    Parser --> Vector[("Qdrant vectors")]
    Vector --> Hybrid["Hybrid retrieval"]
    BM --> Hybrid
    Graph --> Hybrid
    Hybrid --> QA["Q&A pipeline"]
    GitHub --> PR["PR source and diff analysis"]
    Graph --> PR
    PR --> Review["Bounded review evidence"]
    Review --> LLM["Gemini or OpenAI"]
    LLM --> Verify["Source and path verifier"]
    Verify --> API
    QA --> API
    QA -. optional generation .-> LLM
```

### Indexing workflow

Register a public URL or connect an authorized GitHub repository. DevGraph resolves the default branch to a commit, retrieves its tree and selected source at that SHA, and parses files into symbols and code chunks. The indexer builds Neo4j nodes and typed edges, then writes Qdrant and BM25 search data. A successful replacement index records the commit, branch, generation, and partial-coverage status in Neo4j. Search storage can report warnings independently of the graph transaction.

### Hybrid retrieval workflow

Q&A merges Qdrant similarity and BM25 keyword rankings with reciprocal rank fusion, then adds one-hop Neo4j context for selected symbols. The Python pipeline plans with keyword heuristics, retrieves context, generates an answer, and packages retrieved citations. The plan is descriptive and the stages execute in a fixed order. If generation is unavailable, Q&A can summarize retrieved evidence deterministically. Its citation flag means indexed evidence was attached.

With a working `OPENAI_API_KEY`, vector generation uses OpenAI `text-embedding-3-small` at 384 dimensions. Otherwise DevGraph uses a deterministic, normalized hash projection of tokens and character trigrams. Gemini is a text generation option. It does not generate the repository vectors.

### PR analysis workflow

The application reads the PR and its merge base through GitHub REST. It checks diff rows against merge-base and head source, compares Tree-sitter declarations, and maps existing symbols to the indexed graph. With a verified merge-base snapshot, it follows incoming `CALLS`, `IMPORTS`, and `INHERITS` edges to find dependents. AI Review sends bounded source excerpts, path records, and PR metadata to the configured provider after consent. The model returns evidence IDs and line ranges. DevGraph generates quotations from the verified excerpts and validates each accepted finding's anchor and path references.

## Local setup

Use Python 3.12 or 3.13 and Node.js 22.12 or newer. The final checks used Python 3.12.2 and Node.js 22.14.0. Run the backend and frontend in separate terminals. [Vite runtime requirements](https://vite.dev/guide/)

### Backend

```sh
cd Backend
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
# Copy only if no local Backend/.env already exists.
cp -n .env.example .env
```

Fill in the server-side credentials in `Backend/.env`, then run:

```sh
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

The API exposes `/api/health`, `/api/db-check`, and interactive documentation at `http://localhost:8000/docs`.

### Frontend

```sh
cd Frontend
npm ci
VITE_USE_MOCKS=false npm run dev -- --host localhost --port 5173 --strictPort
```

Open `http://localhost:5173`. Vite proxies `/api` to port 8000. Real mode is the default. The explicit sample workspace uses bundled sample data. For hosting, serve `Frontend/dist` with SPA route fallback and route same-origin `/api` traffic to FastAPI. The Vite development proxy is local development configuration.

### Configuration names

| Scope | Environment variables | Purpose |
| --- | --- | --- |
| Required backend settings | `NEO4J_URI`, `NEO4J_USERNAME`, `NEO4J_PASSWORD` | Neo4j credentials |
| Required backend settings | `QDRANT_URL`, `QDRANT_API_KEY` | Qdrant connection |
| Optional | `NEO4J_DATABASE` | Select the database explicitly |
| OAuth feature | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `OAUTH_STATE_SECRET` | GitHub OAuth and signed state |
| Optional model access | `GEMINI_API_KEY`, `OPENAI_API_KEY` | Gemini takes precedence for generation. OpenAI also enables API embeddings. AI Review needs a configured generation provider. |
| Optional runtime settings | `CORS_ORIGINS`, `ENVIRONMENT`, `SSL_CERT_FILE` | Allowed origins, production cookie mode, and custom CA bundle |
| Frontend | `VITE_USE_MOCKS` | Explicit opt-in to mock API behavior for development |

Keep keys, local indexes, and repository registry data outside Git. For Neo4j, use a database where the DevGraph service account can read and write repository-scoped graph data. For Qdrant, use an endpoint and key that can create the `devgraph_chunks` collection and its `repo_id` payload index, query and write points, and delete points when explicitly replacing an index. The collection uses 384-dimensional cosine vectors. Confirm both services with `/api/db-check`.

### GitHub OAuth configuration and permissions

Register a **GitHub OAuth App** and set its authorization callback to `http://localhost:5173/connect` for local use. Put that frontend origin first in `CORS_ORIGINS`, then set the three OAuth settings above. The SPA flow requests `read:user` and `repo`. It reads the user profile, authorized repositories, file contents, PRs, checks and statuses. DevGraph checks GitHub administrator permission before replacing or deleting an existing index. [Creating a GitHub OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) · [GitHub OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)

A GitHub App installation flow is future scope. `GITHUB_APP_ID` and `GITHUB_PRIVATE_KEY_PATH` exist as settings fields. The source implements OAuth user access and does not exchange App JWTs for installation tokens or consume webhooks. A future App integration should map the REST calls to read permissions for Metadata, Contents, Pull requests, Checks, and Commit statuses, and verify restricted installation behavior before adoption. [Choosing GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app)

## Testing

```sh
# Backend/, with its virtual environment active
python -m pytest -q -rs

# On a local Python installation with the readline startup crash
python -c 'import sys; sys.modules["readline"] = None; import pytest; sys.exit(pytest.main(["-q", "-rs"]))'

# Frontend/
npm test
npm run lint
./node_modules/.bin/tsc -b --pretty false
npm run build
```

The write-enabled Neo4j integration test is opt-in through `DEVGRAPH_TEST_NEO4J_URI`, `DEVGRAPH_TEST_NEO4J_PASSWORD`, and optional `DEVGRAPH_TEST_NEO4J_USERNAME` and `DEVGRAPH_TEST_NEO4J_DATABASE`. It requires a disposable loopback database and creates and deletes test data. The normal suite skips it. See the [test and evaluation record](docs/technical/evaluation.md).

## Demonstration

Use [Parcel Desk](demo/parcel-desk/README.md). The two published PRs are open against the same baseline SHA, `e208ba88edd2983b5330a85102859ec294548460`.

1. Sign in, connect the repository, and check the indexed baseline. If creating a fresh demo index, keep the default branch at the PR merge base.
2. Show **Graph → Architecture**, then the symbol dependency view. Inspect an actual source file and ask a repository question.
3. In [breaking PR #1](https://github.com/roshini018/parcel-desk-demo/pull/1), inspect the diff and changed symbols for `quote_shipping`, then run depth-2 Impact Analysis.
4. Generate AI Review, expand the source citations, and follow both the changed-line link and dependency path. The deliberate breaking candidate raises five missing-argument errors in the fixture tests.
5. Repeat with [compatible PR #2](https://github.com/roshini018/parcel-desk-demo/pull/2). Its keyword-only default preserves existing calls. The fixture passes six tests.

| Live workspace | Evidence |
| --- | --- |
| Repository architecture | [Architecture screenshot](docs/presentation/production-polish/screenshots/03-architecture.png) |
| Repository Q&A | [Cited assistant response](docs/presentation/production-polish/screenshots/06-assistant-citations.png) |
| Cross-file impact and review | [Impact graph](docs/presentation/production-polish/screenshots/10-cross-file-impact.png) · [Validated finding](docs/presentation/production-polish/screenshots/11-ai-review-validated-evidence.png) |

![DevGraph showing the breaking Parcel Desk PR, verified merge-base snapshot, and cross-file impact paths](docs/presentation/production-polish/screenshots/10-cross-file-impact.png)

## Limitations and future scope

- One current default-branch snapshot per repository supports PR traversal only when it matches the merge base. Dynamic binding, incomplete parsing, unavailable patches, and retrieval limits constrain coverage.
- PR citation validation establishes locations and graph consistency. It does not prove runtime behavior. DevGraph does not run PR code or post GitHub review comments. Model output can vary, and deduplication can suppress separate caller findings anchored at one site.
- The OAuth session and replay state are process-local. External integrations have availability, privacy and quota constraints. Repository embeddings and Q&A may send code excerpts to providers if enabled.
- Future work includes independently versioned snapshots, broader parser and binding coverage, managed sessions, caller-aware deduplication, and evaluation across more repositories and defect classes.

[Research summary and figure inventory](docs/research/RESEARCH_SUMMARY.md) · [Academic handover and technical documentation](docs/technical/README.md) · [Git and release checklist](docs/technical/release.md)
