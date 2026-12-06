# Parcel Desk GitHub-connected evaluation

DevGraph surfaced the intended missing-argument regression in all three scheduled live reviews of the breaking PR. All three scheduled reviews of the compatible control returned zero findings. The experiment ran on the local DevGraph application using public GitHub source, its configured Neo4j and Qdrant instances, and live Google Gemini.

A [supplementary blinded-input evaluation](blinded/README.md) repeats the six scheduled reviews with PR titles and descriptions withheld.

## Published revisions

| Revision | SHA | GitHub |
| --- | --- | --- |
| Baseline on `main` and both PR merge bases | `e208ba88edd2983b5330a85102859ec294548460` | [Repository](https://github.com/roshini018/parcel-desk-demo) |
| Breaking head | `70fa3a1cdbe42bdc3474ac86aac2ba436b6bd637` | [PR #1](https://github.com/roshini018/parcel-desk-demo/pull/1) |
| Compatible head | `3e80de2463e7f2f88deeb839ed984b84f17a0a7d` | [PR #2](https://github.com/roshini018/parcel-desk-demo/pull/2) |

Both proposals branch directly from the baseline. Both PRs are open. The breaking PR body labels the defect as intentional and asks readers to keep it open. [GitHub revision manifest](evidence/revisions.json) · [Final PR states](evidence/final-pr-states.json)

## Method

1. Clone the public repository. At each revision in the table, run `python3 -B -m unittest discover -s tests -v` from its root. Record the exit code and output.
2. Run DevGraph locally in real mode. Sign in, connect the public repository, and run the standard replacement index against `main`. Require the full recorded index SHA and a verified merge-base snapshot before interpreting impact paths. The automated evaluation initialized a temporary DevGraph session using an actual GitHub credential verified with GitHub. The browser OAuth redirect flow was outside this experiment.
3. Open **Graph → Architecture** to inspect module relationships, then **Symbols → Dependency** to inspect call and inheritance edges. Open **PR Review** and select each PR.
4. In **Files changed**, select each changed file and click **Analyze file symbols**. In **Impact Analysis**, choose depth 2 and click **Run impact analysis**. Confirm the changed callable, direct callers, and transitive paths.
5. In **AI Review**, generate three reviews per PR using the same base and head SHAs and consent to live model processing. The six scheduled trials used DevGraph's normal HTTP review endpoint. The screenshot trials used the browser's **Generate Review** control and made additional live calls.
6. Expand a finding, inspect its citations, and follow **View dependency path**, **Open changed-file diff**, and the source links. Separately compare returned quotes with the public Git objects at their cited SHAs and compare each returned path with both the impact response and the Neo4j graph response.

The first additive index populated the graph and left its revision unverified. Its initial impact response recorded a legacy snapshot with counts unavailable. The standard replacement index for this demo repo recorded the exact baseline and made both snapshots verifiable. The successful run indexed 8 Python files, 20 symbols, and 17 chunks, with zero failed files. Neo4j reported 52 relationships, including 8 `CALLS` and 1 `INHERITS` relationship. [Initial index](evidence/initial-additive-index.json) · [Initial impact](evidence/initial-legacy-impact.json) · [Verified index](evidence/index.json) · [Graph statistics](evidence/graph-stats.json)

The evaluated review implementation sends numbered source lines and constrains the response shape at the provider. DevGraph resolves quotes from exact revisions and checks diff anchors and graph paths locally. This addresses the prior failure where the model quoted a signature at line 6 and cited the excerpt's starting line, 4. The evaluation used that existing local implementation with its evidence checks enabled.

## Tests and impact

| Revision | Unit tests from public clone | Changed files | Changed symbols | Direct / indirect dependent symbols | Affected files |
| --- | --- | ---: | ---: | ---: | ---: |
| Baseline | 5 passed | | | | |
| Breaking | 5 errors, all missing required `insured` | 1 | 1 | 2 / 3 | 4 |
| Compatible | 6 passed | 2 | 3 | 2 / 3 | 4 |

The breaking proposal modifies `quote_shipping` in `parcel_desk/shipping/rates.py`. The compatible proposal also modifies the `ShippingTests` class and adds its `test_insurance_is_opt_in` method. The existing class matched the baseline graph. The added method has no baseline counterpart. The two proposals share the same depth-2 dependents because both change the same callable and impact analysis traverses the baseline graph. [Test output](evidence/unit-tests.json) · [Breaking symbols](evidence/breaking-insurance-symbols.json) · [Compatible symbols](evidence/compatible-insurance-symbols.json)

Call arrows point from caller to callee.

- Direct paths join `order_total` at `checkout/orders.py:10` and `DomesticCarrier.label_price` at `shipping/carriers.py:9` to `quote_shipping` at `shipping/rates.py:6`.
- The report path flows from `shipment_total` at `reporting.py:8` through `order_total` to `quote_shipping`.
- Two unit-test methods reach the same callable through `order_total`. The tracking-label test also exercises the runtime `super()` call. The depth-2 static call paths did not include that call. [Breaking impact](evidence/breaking-insurance-impact.json) · [Compatible impact](evidence/compatible-insurance-impact.json)

## Scheduled live Gemini trials

All six calls returned HTTP 200 and reported Google Gemini model `gemini-3.5-flash-lite`. Each accepted finding was marked `location_validated`.

| PR | Run | Accepted | Rejected by verifier or deduplication | Accepted finding and path IDs |
| --- | ---: | ---: | ---: | --- |
| Breaking | 1 | 1 | 0 | High, “Missing required argument in quote_shipping calls,” `P001` checkout and `P002` carrier |
| Breaking | 2 | 1 | 0 | High, “Missing required argument in quote_shipping calls,” `P001` checkout and `P002` carrier |
| Breaking | 3 | 1 | 1 | High, “Missing required argument in quote_shipping call from order_total,” `P001` checkout |
| Compatible | 1 | 0 | 0 | No finding |
| Compatible | 2 | 0 | 0 | No finding |
| Compatible | 3 | 0 | 0 | No finding |

The missing-argument defect surfaced in each breaking trial. Run 3 missed the carrier in its accepted evidence. The review API exposes a combined rejected count, so the reason for the rejected proposal and its content are unknown. There were no unsupported accepted findings observed in these six trials. The compatible control kept `insured` keyword-only with a default of `False`, and its local tests verified the default quote and explicit insurance fee.

Accepted citations quote the actual signature and call sites on the published breaking head. The independent check compared quoted lines with Git objects, confirmed the primary line is a real diff addition, and matched each cited dependency path to both the impact response and the graph. [Independent check](evidence/independent-evidence-validation.json) · [All response artifacts](evidence/)

## Screenshot index

Chrome captured the real DevGraph UI at 3840 × 2400. The browser capture runs were additional to the six scheduled HTTP trials. Four additional breaking reviews each returned one high-severity finding with both direct paths. Two additional compatible reviews returned no findings. None of those supplemental runs reported a rejected proposal.

| Screen | Evidence |
| --- | --- |
| Repository architecture and dependency graph | [Architecture](screenshots/01-architecture.png) · [Symbol dependency graph](screenshots/02-dependency-graph.png) |
| Breaking proposal | [PR diff](screenshots/03-breaking-pr-diff.png) · [Changed symbols](screenshots/04-breaking-changed-symbols.png) · [Impact graph](screenshots/05-breaking-impact-graph.png) |
| Breaking review | [Finding](screenshots/06-breaking-ai-finding.png) · [Expanded citations](screenshots/07-breaking-source-evidence.png) · [Dependency path](screenshots/08-review-dependency-path.png) · [Highlighted diff line](screenshots/13-review-diff-line-navigation.png) |
| Compatible proposal | [PR diff](screenshots/09-compatible-pr-diff.png) · [Changed test symbols](screenshots/10-compatible-test-symbols.png) · [Impact graph](screenshots/11-compatible-impact-graph.png) · [AI review](screenshots/12-compatible-ai-review.png) |

The browser opened the finding's dependency path, returned from that path to the changed-file diff, and used **Open diff at line 6** to highlight the changed signature. Checkout and carrier source links returned HTTP 200 in the styled capture. The signature page returned HTTP 429, and the independent Git check confirmed its pinned source line and quotation. The rendered architecture view displays some escaped or truncated labels. The symbol graph and captured graph response also record the relationships. [Browser navigation record](evidence/ui-navigation-styled.json) · [Exact-line navigation record](evidence/ui-diff-line-navigation.json)

The DevGraph backend suite passed 224 tests with one skipped. The frontend suite passed 63 tests. The backend test invocation bypassed the local Python environment's crashing `readline` import during pytest startup.

## Interpretation

Static graph paths establish baseline reachability. Unit tests provide separate runtime confirmation. Graph coverage depends on parsing, supported edge types, traversal depth, and revision alignment. Citation validation establishes source location and path consistency. The model still chooses which candidates and caller evidence to propose. GitHub check metadata is contextual, and the review does not run PR code.

The breaking PR body discloses the intended defect, and DevGraph includes PR metadata in the model input. The runs therefore measure retrieval, evidence selection, validation, and presentation with that disclosure. They provide no estimate of unprompted defect discovery or general review accuracy.
