# Parcel Desk demonstration

`base/` is the starting tree for a separate demonstration repository. The two patches are independent proposals against that same base.

| Proposal | Expected behavior |
| --- | --- |
| `breaking-insurance.patch` | Changes `quote_shipping` to require `insured`. Checkout and carrier calls still pass two arguments and raise `TypeError`. The daily report reaches the same checkout call transitively. |
| `compatible-insurance.patch` | Makes `insured` keyword-only with a default of `False`, preserving current calls. Adds a test for the old price and the explicit insurance surcharge. |

## Published GitHub demonstration

The public repository contains the contents of `base/` on `main`. The two proposals were applied independently from that commit. [Parcel Desk on GitHub](https://github.com/roshini018/parcel-desk-demo)

| Branch | Pull request | Status |
| --- | --- | --- |
| `breaking-insurance` | [PR #1](https://github.com/roshini018/parcel-desk-demo/pull/1) | Open, intentional missing-argument defect |
| `compatible-insurance` | [PR #2](https://github.com/roshini018/parcel-desk-demo/pull/2) | Open, compatible control |

Index `main` at `e208ba88edd2983b5330a85102859ec294548460`, the merge base of both PRs. [Published baseline](https://github.com/roshini018/parcel-desk-demo/commit/e208ba88edd2983b5330a85102859ec294548460)

## Local results

Run `python3 -B -m unittest discover -s tests -v` on the baseline and on two fresh copies, each with exactly one patch applied using `git apply`.

| State | Unit tests | Changed files | Changed symbols | Direct / indirect dependent symbols at depth 2 |
| --- | --- | ---: | ---: | ---: |
| Baseline | 5 passed | | | |
| Breaking | 5 errors, each a `TypeError` for missing `insured` | 1 | 1 | 2 / 3 |
| Compatible | 6 passed | 2 | 3 | 2 / 3 |

DevGraph's local source analysis found `quote_shipping` modified in both proposals. In the compatible proposal it also found the modified `ShippingTests` class and the added `test_insurance_is_opt_in` method. The class was unmapped. Dependency counts above came from local Git revisions and an in-memory graph adapter at depth 2.

Prior local-fixture reviews used the configured live `gemini-3.5-flash-lite`. Three final breaking runs each returned one verified finding with the changed signature and both direct callers. Severity varied between high and critical. Three compatible runs each returned zero findings. Those six runs had zero rejected model proposals. The original verifier rejected valid proposals with a misnumbered signature citation. An intermediate prompt-only version also rejected array-shaped citations on one run. The [GitHub-connected evaluation report](../../docs/research/parcel-desk/README.md) records the published-revision results and screenshots.

## DevGraph walkthrough

1. Start the local DevGraph backend and frontend in real mode using the [DevGraph setup](../../README.md). Sign in with GitHub. Import the demo repository and start indexing. Confirm the indexed branch is `main` and the full SHA matches both PR merge bases.
2. In **Graph → Architecture**, inspect the checkout, shipping, and reporting modules. Use **Files** or **Symbols** to inspect the cross-module dependencies and the `TrackedCarrier` inheritance relationship.
3. Open **PR Review** and select the breaking PR. Under **Files changed**, open `parcel_desk/shipping/rates.py`, then choose **Analyze file symbols**. The head signature on line 6 requires `insured`.
4. Open **Impact Analysis**, set **Dependency depth** to 2, and select **Run impact analysis**. Check that the merge-base snapshot is verified and compare the observed counts against the local results.
5. Open **AI Review → Generate Review** and confirm external processing. Expand the finding, check **Open diff at line 6**, follow the links for revision-pinned source citations, and open each **View dependency path**. Check the links land on the expected line or dependency node.
6. Repeat the file, symbol, graph, and AI checks for the compatible PR, including the new test. Expect the same two direct callers to remain reachable, with no missing-argument finding because `insured` defaults to `False`.
7. Record the provider, model, finding count, rejected proposals, missed issues, and unsupported findings per run. Capture the Architecture view, the breaking diff, selected impact path, AI citations, and compatible result where possible.

### Expected paths

- `checkout/orders.py:10` (`order_total`) → `shipping/rates.py:6` (`quote_shipping`).
- `shipping/carriers.py:9` (`DomesticCarrier.label_price`) → `shipping/rates.py:6` (`quote_shipping`).
- `reporting.py:8` (`shipment_total`) → `order_total` → `quote_shipping`.
- The local depth-2 graph also traced two test methods through `order_total`. The unit tests exercise `TrackedCarrier` through `super()`. The static graph may omit that call.

Static paths describe baseline reachability. Local unit tests establish the runtime behavior. AI Review validates locations and graph evidence, and model wording, severity, and findings can vary. These two proposals provide a controlled demonstration of one compatibility issue.
