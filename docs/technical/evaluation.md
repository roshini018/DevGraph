# Testing, evaluation, and limitations

## Release-candidate checks

The [consolidated research summary](../research/RESEARCH_SUMMARY.md) connects these results to the implementation, exact trials, reproduction scripts, and figure inventory.

| Check | Final result |
| --- | --- |
| Backend pytest | 225 passed, 1 skipped. The skipped Neo4j integration test requires a disposable loopback database and performs writes. |
| Frontend Vitest | 65 passed |
| ESLint, TypeScript, Vite production build | Passed. Vite still reports a chunk-size warning. |
| Local runtime | Python 3.12.2 and Node.js 22.14.0 |

The backend run used the local `readline` import workaround documented in the [setup](../../README.md#testing). Pytest reported a Starlette deprecation warning. The recorded count includes parser and chunking, graph contracts, GitHub access, revision-aware impact, evidence validation, provider error handling, and existing-index registration. The frontend tests cover request contracts, graph model generation, PR states, and review rendering. No destructive write tests ran on the configured graph.

## Published Parcel Desk results

Both open PRs share merge base `e208ba88edd2983b5330a85102859ec294548460`. PR #1 requires a new `insured` argument while two callers still pass the old arguments. PR #2 adds `insured` as a keyword-only parameter with a default.

| Measure | Baseline | Breaking PR | Compatible PR |
| --- | --- | --- | --- |
| Unit tests from published revisions | 5 passed | 5 missing-argument `TypeError`s | 6 passed |
| Changed files / symbols | | 1 / 1 | 2 / 3 |
| Depth-two direct / indirect dependent symbols | | 2 / 3 | 2 / 3 |
| Disclosed trials with an accepted finding | | 3 of 3 | 0 of 3 |
| Blinded-input trials with an accepted finding | | 3 of 3 | 0 of 3 |

All scheduled live trials in both conditions reported `gemini-3.5-flash-lite`. Both caller paths were accepted in two of three breaking trials under each condition. In the blinded trial with one accepted caller, the omitted carrier proposal passed independently and was deduplicated when verified with the checkout proposal. The disclosed trial reported one rejected/deduplicated proposal with no exposed classification. Disclosed severities were high in all three breaking runs. Blinded severities were critical twice and high once. [Disclosed record](../research/parcel-desk/README.md) · [Blinded-input record](../research/parcel-desk/blinded/README.md)

The browser polish pass exercised actual GitHub, the verified Neo4j baseline, cited Q&A, PR impact, and live Gemini review. Q&A returned five indexed citations. The browser review returned one validated finding with two direct paths and zero rejected proposals. Isolated database outage tests observed explicit graph-unavailable responses with Neo4j down and a cited assistant response using the remaining retrieval path with Qdrant down. Interactive OAuth completion, live private-repository access, and fresh indexing after the latest changes remain unverified. The sign-in flow reached the OAuth authorize endpoint, and the earlier Parcel Desk evaluation performed live indexing. OpenAI's structured review transport has automated coverage and was not used in these live PR trials. [Browser checks and screenshots](../presentation/production-polish/README.md)

## Limitations to explain at the viva

- The fixture deliberately tests one compatibility change. The disclosed PR body identifies it, and the blinded follow-up removes title and description only. The latter keeps source, revisions, repository identity, and graph evidence visible. Repetitions on these two proposals do not estimate general accuracy.
- Baseline graph dependencies show static reachability. They do not prove the head's import resolution, dynamic dispatch, or runtime behavior. Unsupported languages, incomplete patches, and analysis budgets reduce coverage.
- Q&A and PR Review use different evidence contracts. Q&A attaches indexed snippets. PR Review checks exact revision-sourced lines and supplied paths. Neither validates every model claim or runs PR code.
- Each repository has one current graph snapshot. Sessions and replay state are process-local. Integration latency, quotas, indexing freshness, and source disclosure policies can affect use.
- The current frontend build still warns about the entry and a deferred Mermaid chunk. It was verified as a local build. Deployment and production load testing were outside this evaluation.

Future work includes multiple indexed revisions, stricter OAuth callback and session hardening, caller-aware finding aggregation, broader language and runtime binding coverage, and controlled evaluation on more repositories.
