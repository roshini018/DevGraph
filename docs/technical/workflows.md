# Algorithms and processing workflows

## 1. Repository indexing

1. Canonicalize the repository ID, confirm GitHub access, resolve the default branch to a SHA, and use that SHA for the recursive tree and source reads.
2. Filter supported extensions and respect file and size limits. Parse Tree-sitter declarations and imports. Extract chunks associated with functions, classes, methods, and surrounding file content where available.
3. Build repository-scoped identities and typed edges. Resolve calls with local definitions, compatible import mappings, and unique symbol candidates. Resolve inheritance and recognizable imports from source syntax. Heuristics omit some dynamic and ambiguous bindings.
4. Write graph data in a Neo4j transaction. On replacement, record branch, SHA, generation and partial coverage with the graph. Then update the vector and BM25 indexes. Qdrant or BM25 errors are independent of graph provenance.

## 2. Retrieval and Q&A

BM25 uses code-aware tokenization including identifier pieces, with token overlap as a fallback for small corpora where positive Okapi scores are unavailable. Qdrant uses cosine similarity scoped by repository. The embedding API is OpenAI `text-embedding-3-small` at 384 dimensions. OpenAI failures trigger a cooldown before another attempt and use a deterministic L2-normalized projection of signed token and character-trigram hashes. These two vector spaces have the same length, but their similarity scores are not interchangeable. The collection does not store a distinct named vector space per embedding method.

Reciprocal rank fusion merges by chunk ID using the sum of `1/(60 + rank)` for each one-based rank. The top candidates can expand to nearby callers, callees, or parents in Neo4j. Qdrant failure can leave BM25 retrieval available. The Q&A pipeline uses a heuristic plan string, one retrieval stage, optional Gemini or OpenAI generation, and a deterministic evidence summary if generation is unavailable. It packages up to five indexed citations, keeping the top three as grounding even if the answer does not name them. Its `verified` flag marks the presence of indexed citations. It does not verify every statement against the pinned Git source.

## 3. GitHub diff and changed symbols

The PR client loads live metadata, paginates changed files, resolves the merge base from GitHub compare, and downloads source by immutable commit. The patch parser tracks old and new line numbers and distinguishes patch availability, truncation, and size limits. Source analysis checks patch rows against both revisions before trusting line locations.

The declaration matcher groups AST symbols by kind, parent, and name, then selects those intersecting changed lines or affected by the file operation. It returns added, modified, deleted, or renamed symbols with relevant revision locations. A narrow rename heuristic pairs a unique removed and added declaration in one edit block when the declaration and body match except for the name. Ambiguous declarations and incomplete patches reduce coverage instead of creating guessed graph matches.

## 4. Commit-compatible impact

A replacement graph snapshot is verified for PR impact when its recorded commit equals the GitHub merge base, its branch matches the PR base branch, and an index generation exists. Exact graph mapping uses the baseline symbol's path, kind, name, range, signature where present, and parent for methods. Additions without a baseline counterpart are reported as new. Candidate or incompatible snapshots cannot supply verified dependency paths.

A bounded breadth-first search starts from eligible changed symbols or file seeds. It walks incoming `CALLS`, file-level `IMPORTS`, and `INHERITS` edges and keeps a shortest explanation for each seed and dependent. It checks the graph generation after traversal and drops paths if the snapshot changed. Defaults and bounds include a depth of two in the PR interface, a maximum depth of four, 60 changed files, up to 100 seeds, 24 incoming neighbors per target, and up to 750 visited seed/node states. Counts are unavailable when verification fails. Counts from a partial verified snapshot retain a coverage warning.

## 5. AI Review and evidence validation

The review collector uses the real GitHub patch, exact base/head source excerpts, verified graph paths, and optional aggregate head check/status metadata. It prioritizes changed lines and relevant callers, with ceilings of 18 review files, eight paths and a 38,000-byte prompt budget. A conservative secret guard filters sensitive paths and text. Repository content remains untrusted model data. Review generation requires user consent and a configured Gemini or OpenAI provider.

The transport requests a structured response. Each proposed finding references evidence IDs and an absolute line range. The verifier checks those references against supplied records, resolves exact quotes from source, and requires the primary citation to intersect a changed line. A claimed path must exist, admit the cited change anchor, and link to at least one citation. A `cross_file` category requires another file's head reference line. Context-only citations must belong to cited paths. Static reference syntax cannot establish runtime binding.

The verifier rejects malformed or unsupported proposals and deduplicates by change site/category or normalized title. It rechecks PR revisions around generation. The returned `location_validated` status describes the evidence anchors. It does not establish that the model's explanation, predicted consequence, or severity is correct. The blinded experiment shows that current deduplication can remove a second valid caller at the same changed site.
