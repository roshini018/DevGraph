# Database and knowledge graph schema

## Neo4j

The index is scoped by a normalized GitHub `owner/repo` ID. Node IDs incorporate the repository, path, and symbol identity where applicable. The graph builder uses parameterized Cypher `MERGE` operations. `graph.py` defines uniqueness-constraint helpers and the ingestion logic.

| Node label | Data recorded |
| --- | --- |
| `Repository` | Repository identifier and metadata, default branch, and replacement-index provenance |
| `File` | Repository-relative path, language, line count, size, extension |
| `Class`, `Interface` | Name, source file, declaration range, and available signature data |
| `Function`, `Method` | Callable name, file and declaration range, signature, and class context for methods |
| `Import` | Parsed import statement identity and line range |
| `CodeChunk` | Chunk ID, path, kind, optional symbol name, line range, content, context, and token count |

| Relationship | Stored direction |
| --- | --- |
| `CONTAINS` | Repository → File |
| `DEFINES` | File → class, interface, or function. Class → method. |
| `IMPORTS` | File → import statement node, or importing file → resolved target file |
| `HAS_CHUNK` | File → source chunk |
| `CALLS` | Caller → callee, with a call-site line |
| `INHERITS` | Child declaration → parent declaration |

PR impact uses incoming `CALLS` between callables, incoming file-level `IMPORTS`, and incoming `INHERITS` between classes or interfaces. These relationships represent possible dependencies. Structural edges and import-statement nodes do not enter that traversal.

Verified replacement indexes set `indexed_commit_sha`, `indexed_branch`, `index_generation`, and `index_partial` in the graph transaction. The generation lets PR analysis detect a concurrent replacement. Additive or legacy indexing cannot establish a verified PR-impact snapshot. Qdrant and BM25 are updated separately and are not covered by Neo4j's transactional provenance.

## Qdrant and local data

- The `devgraph_chunks` collection uses 384-dimensional cosine vectors. Points use deterministic UUIDs derived from chunk IDs and carry repository ID, path, symbol, kind, source range, content, context, language, and token count. Retrieval filters by repository using the payload field `repo_id`.
- BM25 serializes source chunks and index inputs in `Backend/app/data/bm25_*.json`. It loads cached data for retrieval when necessary. The files contain source material and must be treated as repository data.
- `Backend/app/data/repos.json` is a runtime repository registry. It can contain private repository names and status metadata. The session token is kept in server memory and accessed through an HttpOnly cookie. The registry is excluded from the proposed release.
- The API uses Pydantic models for source and graph records. `PullRequest`, `ChangedFile`, `FileAnalysis`, `PullImpact`, and `ReviewResult` model the PR pipeline. A review result includes base/head provenance, coverage, graph status, accepted findings, citations and paths, provider/model, and a rejected-proposal count.
