# API endpoint inventory

Use `/docs` or `/openapi.json` on the FastAPI server for executable schemas. The browser uses same-origin `/api` requests. Repository slugs are canonical `owner/repo`. In paths with a single encoded repository parameter, encode the slash as required by the client. PR routes spell out `{owner}/{repo}` as separate segments.

## Core, identity, and repository discovery

| Method | Endpoint | Function |
| --- | --- | --- |
| GET | `/`, `/api/health`, `/api/db-check` | API information, health, and Neo4j/Qdrant connectivity |
| GET | `/api/auth/github/status`, `/api/auth/github/url` | OAuth configuration and signed authorization URL |
| POST | `/api/auth/github/callback` | Exchange OAuth code and create session |
| GET / POST | GET `/api/auth/session`, POST `/api/auth/logout` | Inspect or invalidate the session |
| GET | `/auth/github/init`, `/auth/github/callback` | Additional server-side OAuth routes |
| GET | `/api/repos`, `/api/github/repos` | Repository discovery through the app and authenticated GitHub route |
| POST | `/api/repos/public`, `/api/repos/connect` | Validate a public URL or connect an accessible repository |

## Source, graph, and Q&A

In this table, `R` is `/api/repos/{repo_id}`.

| Method | Endpoint | Function |
| --- | --- | --- |
| GET | `R/tree`, `R/file`, `R/status` | Repository tree, file source by path, and index status |
| POST | `/api/parse` | Parse submitted source |
| GET / POST | `R/parse-file` | Parse a repository file |
| POST | `R/parse-tree` | Batch-parse eligible source |
| POST | `R/graph/index`, `R/retry` | Run or retry repository indexing |
| GET | `R/graph`, `R/graph/stats` | Graph elements and aggregate counts |
| DELETE | `R/graph` | Remove the repository's graph and associated search data. Requires administrator access. |
| GET | `R/node/{node_id}`, `R/connection` | Node detail and a shortest connection path between selected nodes |
| GET | `R/files`, `R/search` | Indexed files/symbols and search matches |
| POST | `R/impact`, `R/ask` | Workspace target impact and repository question answering |

## Pull requests

In this table, `P` is `/api/repos/{owner}/{repo}/pulls`.

| Method | Endpoint | Function and input |
| --- | --- | --- |
| GET | `P` | Paginated list or search. Accepts status, query, page, and page size. |
| GET | `P/{number}` | PR metadata and current base/head refs and SHAs |
| GET | `P/{number}/files` | Changed files and structured diff hunks. Accepts `base_sha`, `head_sha`, and `page`. |
| GET | `P/{number}/analysis` | Changed symbols for one file. Accepts the SHAs, `path`, and `page`. |
| GET | `P/{number}/impact` | Commit-compatible dependency traversal. Accepts the SHAs and `depth` from 1 to 4. |
| POST | `P/{number}/review` | Generate a structured review. Send JSON with `base_sha`, `head_sha`, and `allow_external_processing: true`. |

Repository routes verify current GitHub access. Public GitHub reads may work without a session. AI Review requires a valid session, a generation provider, and explicit processing consent. Missing data and partial results are represented in coverage and limitations. A changed PR revision returns a conflict rather than silently reusing old evidence. None of these PR routes merges a PR or posts a GitHub review.
