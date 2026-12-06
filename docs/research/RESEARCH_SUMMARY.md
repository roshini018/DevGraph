# DevGraph research summary

DevGraph is a GitHub repository analysis workspace that combines source parsing, a knowledge graph, hybrid code retrieval, and evidence-checked pull request review. Its research contribution is a workflow for tracing a proposed change to affected callers and making an AI finding inspectable through revision-bound source citations and graph paths. This summary describes the implemented system and the recorded Parcel Desk experiment. It makes no general accuracy or latency claim.

[Technical handover](../technical/README.md) · [Setup and demonstration](../../README.md) · [Release audit and commit plan](../technical/release.md)

## 1. Architecture and data flow

The frontend uses React, TypeScript, React Router, Zustand, Tailwind CSS, and Vite. React Flow displays dependency graphs, Dagre supplies graph layout, and Mermaid renders architecture views. The Python backend uses FastAPI, Pydantic, HTTPX, and Tree-sitter. GitHub REST supplies repository metadata, PRs, diffs, and source. Neo4j stores source structure, Qdrant stores code vectors and payloads, and a local BM25 index supplies lexical retrieval.

```mermaid
flowchart LR
  UI["React workspace"] --> API["FastAPI"]
  API <--> GH["GitHub REST and OAuth"]
  GH --> IX["Commit-pinned indexing and Tree-sitter"]
  IX --> NG[("Neo4j")]
  IX --> QD[("Qdrant")]
  IX --> BM[("BM25 cache")]
  QD --> R["Rank fusion and graph expansion"]
  BM --> R
  NG --> R
  R --> QA["Repository Q&A"]
  QA --> LG["Optional external generation"]
  QA --> API
  GH --> PR["PR diffs and changed declarations"]
  NG --> PR
  PR --> E["Revision-bound review evidence"]
  E --> L["Structured Gemini or OpenAI response"]
  L --> V["Citation and path validation"]
  V --> API
```

The indexer resolves the default branch to a commit, fetches the tree and supported source at that SHA, and builds AST symbols and code chunks. Default extensions are `.py`, `.js`, `.jsx`, `.ts`, and `.tsx`. Selection and parser support for additional variants are documented in the technical handover. Neo4j uses the labels `Repository`, `File`, `Class`, `Method`, `Function`, `Interface`, `Import`, and `CodeChunk`. Stored relationships are `CONTAINS`, `DEFINES`, `HAS_CHUNK`, `CALLS`, `INHERITS`, and `IMPORTS`. The graph records repository-scoped identities and source locations. A verified replacement index writes branch, SHA, generation, and partial-coverage status with the graph transaction. Qdrant and BM25 writes follow separately. [Schema and storage](../technical/data-model.md) · [Indexer](../../Backend/app/routes/graph.py) · [Graph ingestion](../../Backend/app/graph.py)

## 2. Retrieval, embeddings, and repository Q&A

| Component | Verified implementation |
| --- | --- |
| Lexical retrieval | Repository-scoped `BM25Okapi` over indexed chunks. The tokenizer lowercases code tokens and includes camelCase and snake_case pieces. Nonpositive BM25 scores can fall back to token overlap in the file path, symbol, and chunk text. |
| Vector generation | Indexing embeds the concatenation of file path, symbol name, and chunk content. Queries embed the question. With a working OpenAI key, the client requests `text-embedding-3-small` at 384 dimensions and sends up to 8,000 input characters. Missing keys or provider errors use a normalized deterministic hash projection of code tokens and character trigrams. A failed provider attempt starts a process-local cooldown of roughly five minutes. |
| Dense retrieval | Qdrant searches `devgraph_chunks` by cosine similarity, filtering points by exact canonical repository ID. The collection uses a single 384-dimensional vector space. It does not isolate vectors by embedding method, so a dimension match does not make external and fallback embeddings comparable. |
| Fusion | Q&A requests up to eight results from each branch. Reciprocal rank fusion sums `1 / (60 + r)` over the lists containing the chunk, with one-based rank `r`, groups by `chunk_id`, and sorts by cumulative score. Neo4j is used after fusion and does not contribute a third ranked list. |
| Graph neighborhood | The first six fused chunks are candidates for expansion. Those with a symbol and file path are matched in Neo4j using repository, symbol name, and file path. One hop retrieves incoming `CALLS` (callers), outgoing `CALLS` (callees), and outgoing `INHERITS` (parents). The query limits expansion to 30 symbol rows. The prompt uses at most ten graph rows and eight code chunks, with each excerpt capped at 2,000 characters. |
| Q&A generation and citations | A keyword heuristic records a descriptive plan. The Python implementation then follows a fixed plan, retrieve, generate, and verify sequence. Gemini takes precedence when configured, followed by OpenAI as the configuration alternative. When generation yields no answer, the pipeline can format the retrieved evidence deterministically. Citation packaging inspects up to five retrieved chunks, always retaining the top three when present, and includes later candidates when the answer mentions the file or symbol. The Q&A `verified` flag indicates that indexed citations were attached. It is not claim-by-claim validation or revision-bound PR citation verification. |

Gemini is a text-generation provider in this implementation. There is no Gemini embedding path, tool-using agent loop, LangGraph workflow, or multi-agent orchestration. Repository Q&A and PR review use different evidence pipelines. PR review does not retrieve its evidence through BM25, Qdrant, or RRF. [BM25](../../Backend/app/bm25_index.py) · [Embedding and Qdrant client](../../Backend/app/vector_store.py) · [RRF and neighborhood expansion](../../Backend/app/hybrid_rag.py) · [Q&A and provider transport](../../Backend/app/agent.py)

## 3. PR analysis and evidence validation

1. Read PR metadata and changed files from GitHub. Resolve the merge base through GitHub Compare and fetch both source sides at immutable SHAs. Validate the patch rows against source before interpreting line numbers.
2. Parse both revisions with Tree-sitter. Detect changed declarations by their kind, parent, name, and overlap with changed lines, with a narrow rename rule for a unique matching declaration and body in the same edit block. Preserve uncertainty for ambiguous matches or incomplete patches.
3. Require the Neo4j replacement snapshot to match the merge-base SHA and PR base branch, with an index generation present. Map existing changed declarations to baseline graph nodes using source identity and location. Traverse incoming `CALLS`, file-level `IMPORTS`, and `INHERITS` with bounded breadth-first search and retain a shortest path per seed and dependent. Recheck graph generation before returning paths. The configured experiment used depth 2. PR impact allows a maximum depth of 4 and examines up to 60 changed files.
4. Collect bounded changed excerpts, baseline graph paths, relevant revision-bound caller excerpts, and aggregate head checks when available. The review collector caps changed files at 18, paths at 8, and the prompt at 38,000 bytes. The input uses numbered source lines and evidence IDs. It treats repository text as data and applies a secret guard.
5. Ask the provider for a structured proposal with evidence IDs, line ranges, and optional path IDs. Resolve quotes from the fetched source, require the first citation to intersect an actual changed line, and verify that every cited path links the anchor and supporting context. The `cross_file` category additionally requires a cited head reference in another file. When revisions change, discard stale results.
6. Deduplicate by change site and category or normalized title. The accepted `location_validated` flag establishes source and path consistency, not semantic correctness, runtime binding, or severity. The ordinary API combines malformed/rejected proposals and duplicates into one count.

[PR models and patch parser](../../Backend/app/pull_requests.py) · [Changed-symbol detector](../../Backend/app/pr_analysis.py) · [Traversal](../../Backend/app/pr_impact.py) · [Review evidence collector](../../Backend/app/pr_review_evidence.py) · [Verifier](../../Backend/app/pr_review.py)

## 4. Published fixture and experimental protocol

The [public Parcel Desk repository](https://github.com/roshini018/parcel-desk-demo) is a controlled Python fixture with rate calculation, checkout, carrier labels, reporting, and tests. The two PRs remain open in the recorded experiment. Neither was merged.

| Role | Exact Git SHA | Published reference |
| --- | --- | --- |
| Indexed `main` and shared merge base | `e208ba88edd2983b5330a85102859ec294548460` | [Baseline commit](https://github.com/roshini018/parcel-desk-demo/commit/e208ba88edd2983b5330a85102859ec294548460) |
| Breaking PR head | `70fa3a1cdbe42bdc3474ac86aac2ba436b6bd637` | [PR #1](https://github.com/roshini018/parcel-desk-demo/pull/1) |
| Compatible PR head | `3e80de2463e7f2f88deeb839ed984b84f17a0a7d` | [PR #2](https://github.com/roshini018/parcel-desk-demo/pull/2) |

PR #1 makes `insured` a required third argument to `quote_shipping`, leaving old call sites unchanged. PR #2 keeps those calls compatible by making the new argument keyword-only with a default of `False` and adds an opt-in insurance test. Unit tests were executed from the pinned public revisions. DevGraph used GitHub source and an actual Neo4j replacement index. An initial additive index was correctly reported as legacy and was replaced before the scheduled trials. The verified baseline indexed 8 files, 20 symbols, and 17 chunks. Neo4j's saved statistics reported 52 graph relationships. [Revision manifest](parcel-desk/evidence/revisions.json) · [Final PR states](parcel-desk/evidence/final-pr-states.json) · [Unit-test logs](parcel-desk/evidence/unit-tests.json) · [Verified index](parcel-desk/evidence/index.json) · [Graph statistics](parcel-desk/evidence/graph-stats.json)

- **Disclosed condition.** Three scheduled reviews per PR used the normal GitHub-connected application endpoint and production PR metadata. The breaking title and description disclosed the deliberate incompatibility. Additional browser capture runs are separate from these six trials. [Protocol and outcomes](parcel-desk/README.md)
- **Blinded-input condition.** The isolated harness removed only `pull_request.title` and `pull_request.description` immediately before generation. It retained the same pinned code, changed symbols, graph paths, and original instructions, and supplied no test execution results or ground-truth labels. The fixed PR order was 1, 2, 2, 1, 1, 2, with no retry or fallback. Saved requests were identical within each PR's three trials. [Protocol, exact revisions, settings, and implementation fingerprints](parcel-desk/blinded/trials/protocol.json)
- **Provider and audit.** All 12 scheduled reviews completed with HTTP 200 and reported live `gemini-3.5-flash-lite`. The blinded request configuration used temperature 0.1 and a 4,500-token output limit. Independent checks matched quotations to published Git objects and cited paths to the saved impact and Neo4j graph. [Disclosed citation validation](parcel-desk/evidence/independent-evidence-validation.json) · [Blinded input and citation audit](parcel-desk/blinded/independent-audit.json)

## 5. Results and citation trace

| Measure | Baseline | PR #1 breaking | PR #2 compatible |
| --- | ---: | ---: | ---: |
| Unit test outcomes | 5 passed | 5 missing-argument errors | 6 passed |
| Changed files / symbols | | 1 / 1 | 2 / 3 |
| Direct / indirect dependent symbols at depth 2 | | 2 / 3 | 2 / 3 |
| Affected files at depth 2 | | 4 | 4 |
| Disclosed trials with an accepted finding | | 3/3 | 0/3 |
| Blinded-input trials with an accepted finding | | 3/3 | 0/3 |

The common direct dependents are checkout and carrier pricing. Reporting and two test methods reach the changed callable indirectly through checkout. The compatible proposal still changes the callable, so potential dependency counts remain the same despite preserving runtime compatibility. [Breaking impact](parcel-desk/evidence/breaking-insurance-impact.json) · [Compatible impact](parcel-desk/evidence/compatible-insurance-impact.json)

| Evidence ID | Exact breaking-head location | Resolved source or path |
| --- | --- | --- |
| `E002` | `parcel_desk/shipping/rates.py:6` | `def quote_shipping(weight_grams: int, zone: str, insured: bool) -> int:` |
| `E005` | `parcel_desk/checkout/orders.py:10` | `delivery_cents = quote_shipping(weight_grams, zone)` from `order_total`, with a direct `CALLS` path `P001` to `quote_shipping` |
| `E007` | `parcel_desk/shipping/carriers.py:9` | `return quote_shipping(weight_grams, zone)` from `DomesticCarrier.label_price`, with a direct `CALLS` path `P002` to `quote_shipping` |

The table shows code inline. Raw records preserve the exact source indentation. `shipment_total` at `parcel_desk/reporting.py:8` reaches `quote_shipping` through `order_total`. The browser confirmed navigation from a finding to the dependency path and to the changed signature line. GitHub rate-limited one signature-page navigation during capture, and the independent Git check still confirmed its pinned quotation. [Example accepted review](parcel-desk/evidence/breaking-insurance-review-1.json) · [Exact-line browser navigation](parcel-desk/evidence/ui-diff-line-navigation.json)

| Breaking-review behavior | Disclosed | Blinded input |
| --- | --- | --- |
| Accepted severities across three runs | High, high, high | Critical, critical, high |
| Accepted findings with both direct callers | 2/3 | 2/3 |
| Rejected or deduplicated proposals | 1, exact cause unavailable in the saved API response | 1, confirmed deduplication |
| Accepted finding in the reduced-coverage run | Checkout only | Checkout only |

In blinded trial 04, Gemini proposed separate checkout and carrier findings. Each passed the verifier in isolation, but both used the same changed anchor and category. The combined run kept checkout and deduplicated carrier. This is an omission from accepted evidence rather than a failure of the model to propose the carrier. The same run's free-text summary also grouped the indirect reporting caller with direct callers. Use the typed graph and verified findings for path claims. [Blinded raw response](parcel-desk/blinded/trials/04-pr-1/model-response.txt) · [Validation decisions](parcel-desk/blinded/trials/04-pr-1/validation.json)

Disclosed response records are available for [breaking runs 1](parcel-desk/evidence/breaking-insurance-review-1.json), [2](parcel-desk/evidence/breaking-insurance-review-2.json), and [3](parcel-desk/evidence/breaking-insurance-review-3.json), and [compatible runs 1](parcel-desk/evidence/compatible-insurance-review-1.json), [2](parcel-desk/evidence/compatible-insurance-review-2.json), and [3](parcel-desk/evidence/compatible-insurance-review-3.json). The blinded report links the six [numbered trial records](parcel-desk/blinded/README.md#trial-results).

## 6. Final QA and integration coverage

| Check | Result |
| --- | --- |
| Backend pytest | **225 passed, 1 intentionally skipped**. The Neo4j write test requires a disposable loopback database. The local Python run used the documented `readline` workaround. |
| Frontend Vitest | **65 passed** |
| TypeScript, ESLint, production build | **Passed** |
| Vite minified entry chunk | **1,241.00 kB → 546.42 kB**. The build still warns about the entry chunk and a **662.08 kB** on-demand Mermaid dependency. Build sizes are not browser timing measurements. |
| Browser and live services | Real GitHub public repository, existing verified Neo4j index, PR navigation and review. Repository Q&A returned five indexed citations. The live browser PR review returned one location-validated finding with checkout and carrier paths and zero rejected proposals. |
| Isolated failure tests | Unreachable Neo4j returned HTTP 503 for graph and statistics, while PR impact reported snapshot unavailable. With Qdrant unreachable, Q&A returned four indexed citations via the remaining retrieval path. |

**Unverified after the latest changes:** Interactive OAuth completion, live private-repository access, and a fresh end-to-end indexing job. The browser reached GitHub's OAuth authorization endpoint, then used a temporary local DevGraph session backed by a real GitHub credential for authenticated checks. Private-repository authorization has automated coverage without live private contents. The earlier Parcel Desk experiment performed live indexing. The latest pass checked recognition and use of that existing verified index. [QA report](../presentation/production-polish/README.md) · [Browser check record](../presentation/production-polish/browser-checks.json) · [Live browser review response](../presentation/production-polish/live-review.json)

## 7. Figure inventory

These are the latest application captures from the final QA pass, all **3840 × 2400**, using actual Parcel Desk data. The public repository overview has the signed-in account badge redacted. The original is retained locally and ignored by Git.

| Figure | Suggested caption |
| --- | --- |
| [1](../presentation/production-polish/screenshots/01-repository-overview.png) | Repository overview showing the connected Parcel Desk repository and index readiness. |
| [2](../presentation/production-polish/screenshots/02-indexing-ready.png) | Existing baseline index in its ready state. |
| [3](../presentation/production-polish/screenshots/03-architecture.png) | Module relationships in the Mermaid architecture view. |
| [4](../presentation/production-polish/screenshots/04-dependency-graph.png) | Symbol dependency graph and graph search. |
| [5](../presentation/production-polish/screenshots/05-code-explorer.png) | Repository source and code navigation. |
| [6](../presentation/production-polish/screenshots/06-assistant-citations.png) | Repository Q&A with retrieved source citations. |
| [7](../presentation/production-polish/screenshots/07-pull-request-list.png) | Published breaking and compatible PRs in DevGraph. |
| [8](../presentation/production-polish/screenshots/08-changed-file-diff.png) | Breaking PR diff with the new required parameter. |
| [9](../presentation/production-polish/screenshots/09-changed-symbols.png) | Changed-symbol analysis for the shipping declaration. |
| [10](../presentation/production-polish/screenshots/10-cross-file-impact.png) | Verified merge-base impact graph at depth two. |
| [11](../presentation/production-polish/screenshots/11-ai-review-validated-evidence.png) | Accepted live AI review finding with validated source evidence. |
| [12](../presentation/production-polish/screenshots/12-review-dependency-path.png) | Dependency path opened from the accepted review finding. |

Earlier experiment captures, including compatible-PR comparisons and exact diff line navigation, are separately indexed in the [published experiment's screenshot table](parcel-desk/README.md#screenshot-index).

## 8. Limitations and reproducibility

- This is one repository and one deliberately constructed compatibility defect, with two pinned proposals and three repetitions per proposal per condition. The disclosed and blinded runs occurred separately. There is no estimate of general accuracy, statistical significance, or a causal effect of withholding metadata. The blinded condition retains repository and PR identity and natural cues in the code.
- Graph paths represent baseline static reachability. Runtime dispatch, imports that change at the PR head, and dynamic behavior can defeat static resolution. The depth-two counts are observed graph dependents, not a count of all failures. The fixture unit tests supply independent runtime evidence.
- The current graph covers one default-branch snapshot. Unsupported languages, missing or truncated patches, ambiguous declarations, incompatible snapshots, and file, traversal, and model-context budgets constrain coverage. A verified snapshot may still be partial.
- Model citations verify locations and accepted path consistency, not every inference, free-text summary, category, or severity. An accepted result can omit a supported caller because of deduplication. There is no case-level classification for the single rejected proposal in the disclosed run.
- OpenAI's structured review transport has automated coverage, but the scheduled live review results apply to the stated Gemini model. Q&A citations and embedding-provider fallback are separate capabilities and were not evaluated as a retrieval-accuracy benchmark. External services, quotas, credentials, and privacy policy affect reproducibility. Deployment and production load testing were outside the evidence.

Reproduce the local fixtures with the [Parcel Desk guide](../../demo/parcel-desk/README.md). The disclosed evidence directory retains GitHub API results, PR impact and symbol responses, review response JSON, and independent source/path checks. The blinded trial directories retain exact provider request bodies without authentication headers, raw returned model text, attempt records, verifier decisions, and final results. Use the existing [blinded experiment harness](parcel-desk/blinded/run_experiment.py) and [independent audit script](parcel-desk/blinded/audit_results.py) with the [published protocol](parcel-desk/blinded/README.md#reproduce-and-inspect). The disclosed experiment preserved application API responses. It did not preserve the same per-trial provider-level transcript as the blinded harness. [Disclosed evidence directory](parcel-desk/evidence/) · [Blinded trial artifacts](parcel-desk/blinded/trials/)

The [final commit sequence and publication audit](../technical/release.md) cover staged groups, local artifact exclusions, and decisions still required before publishing.
