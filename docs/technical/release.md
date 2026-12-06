# Git and release preparation

The seven approved groups below form the local release sequence. They use explicit paths and reviewed hunks. This sequence does not authorize a push or deployment.

## Data and credential audit

| Material | Release decision |
| --- | --- |
| Backend and frontend source, tests, dependency manifests, lockfile | Include reviewed changes. The frontend lockfile references the public npm registry. |
| `Backend/.env.example` | Include variable names and placeholders only. |
| `Backend/.env`, other environment overrides, private keys, and credential files | Local only. The working environment file is ignored and untracked. |
| `Backend/app/data/repos.json` | Local only. The current working copy contains private repository metadata. Exclude the modified contents from all staging. |
| `Backend/app/data/bm25_*.json` | Local only. Rebuild by indexing. These files duplicate source excerpts from indexed repositories. |
| Local database files, caches, Vite output, package installations, virtual environments, and logs | Local or CI artifacts. No database files were found in the reviewed workspace outside dependencies. |
| Scratch scripts or service logs in temporary directories | Local only. Include the documented blinded experiment harness under `docs/research/parcel-desk/blinded/`. |
| Parcel Desk fixture, guide, published-revision evidence, and screenshots | Include the reviewed public assets. The account badge was removed from the public repository-overview capture. The original is retained locally under an exact ignore rule. |

A path-only scan checked worktree candidates and blobs reachable from local refs for common private-key and token patterns, and compared current configured secret values without printing them. No matches to current configured secrets were found. The token-like fixtures in the review and frontend URL-validation tests are synthetic test inputs. Scanning is a release check and cannot establish that all arbitrary confidential text is absent.

Publication candidates were also checked for private repository identifiers from the local registry, unrelated account handles, email addresses, local paths, and credential patterns. This included OCR of the 25 public screenshots and validation that all 84 saved blinded-input source records reference the public fixture. No matches were found in those publication artifacts after redaction. OCR and pattern checks cannot guarantee detection of arbitrary confidential text.

The release hygiene commit removes the following files from Git tracking. All three local files remain present and matched their pre-removal SHA-256 checksums. Repository-scoped ignore rules cover the generated BM25 caches and registry:

- `Backend/app/data/bm25_kandakatlarithwik_mediai.json`
- `Backend/app/data/bm25_pallets_flask.json`
- `Backend/app/data/repos.json`

Earlier commits still contain the tracked data and would remain reachable if the existing history were published. Review whether the historical source excerpts and repository metadata may be redistributed before exposing that history. The cleanup preserved local data and left history intact. No project-level license file is currently tracked. The project owners should confirm the publication license and third-party attribution before making reuse claims.

### Historical data assessment

The reachable historical copies originate at `eb0cf31`. The two BM25 files contain 642 and 325 source-bearing chunks from 142 and 33 source files, respectively. The historical registry has two entries, neither flagged private. GitHub currently reports both source repositories as public. Their visibility when the caches were created and the rights to redistribute the copied code remain unverified. The scan found no common credential signatures, exact current configured secrets, sensitive filenames, or matches to the private repository identifiers in the current local registry in these historical blobs. The ignored registry on disk contains 45 entries, including 11 marked private. Those current registry entries were excluded from the release. [Historical source repository](https://github.com/kandakatlarithwik/mediai) · [Flask](https://github.com/pallets/flask)

## Local commit sequence

The shared GitHub client and pinned indexing implementation belong to core because authorization and graph indexing already use them. PR analysis and impact follow as standalone layers. The review commit mounts the shared backend router and frontend workspace once all dependencies are present. Tests for those connected routes and panels travel with that commit.

| Commit message | Files or hunks |
| --- | --- |
| `chore(release): keep generated indexes and private local data out of Git` | `.gitignore`, `Backend/.env.example`, and the three approved index-only removals. |
| `fix(core): harden GitHub access, indexing, retrieval, and workspace recovery` | `Backend/app/repo_id.py`, the shared GitHub client in `Backend/app/pull_requests.py`, `Backend/main.py` excluding PR-router wiring, `Backend/app/graph.py` and graph tests, `Backend/app/bm25_index.py`, `chunker.py`, `hybrid_rag.py`, `models.py`, `neo4j_queries.py`, `vector_store.py`, `routes/parse.py`, `routes/graph.py`, including authorization, index status, and provenance; backend API, access, repo-ID, parser and RAG tests and `Backend/tests/conftest.py`. Frontend API client and tests, auth/repo/index screens, guards, shared store, code/assistant pages and shared workspace panels other than PR navigation and layout. |
| `feat(graph): improve architecture and dependency exploration` | `Frontend/package.json` and lockfile, graph/impact/connections pages, `Frontend/src/pages/workspace/graph/`, `Frontend/src/pages/workspace/impact/`, graph-specific shared UI/type hunks, and lazy graph/impact routes. |
| `feat(pr): add GitHub pull request and revision-bound diff services` | `Backend/app/pr_analysis.py` and `Frontend/src/api/pullRequests.ts`. The shared GitHub client is already in core, and integration tests follow with router wiring. |
| `feat(graph): add commit-aware pull request impact analysis` | `Backend/app/pr_impact.py`. Pinned graph provenance is already in core. The PR Impact panel and route tests follow with the integrated PR UI. |
| `feat(review): deliver evidence-verified AI pull request reviews` | `Backend/app/agent.py`, `pr_review.py`, `pr_review_evidence.py`, `pr_review_models.py`, `routes/pull_requests.py`, PR router imports in `Backend/main.py`, and `test_pr_review.py`, `test_pull_impact.py`, `test_pull_requests.py`. Frontend `src/api/pullReview.ts`, `PullReviewPage.tsx` and test, `workspace/pulls/`, and PR-specific App, layout and top-bar hunks. |
| `docs: add academic handover, research summary, and release guide` | `README.md`, `demo/parcel-desk/`, `docs/technical/`, `docs/research/RESEARCH_SUMMARY.md`, and reviewed public evidence in `docs/research/parcel-desk/` and `docs/presentation/production-polish/`. Include the redacted overview and exclude its ignored original. |

If a shared file does not split cleanly, combine the dependent commits and retain the same review boundaries in the staged diff. Before any push, inspect staged paths and the staged content, repeat the secrets scan, verify the remote and branch, and confirm the expected repository visibility. Ignore rules apply to untracked files and are no substitute for reviewing the staged diff.

## Release status and deployment boundary

Local commit approval covers the groups above. Publication still depends on the history and licensing decisions above.

Before hosting the app for other users, review the broad OAuth scope and strengthen the auth boundary. In particular, the SPA callback currently validates HMAC state only when provided, and session and replay state are process-local. The mitigation for a public deployment is outside this documentation change. Also establish a deployment policy for sending repository excerpts to configured providers, protecting the graph and search databases, and retaining local artifacts.
