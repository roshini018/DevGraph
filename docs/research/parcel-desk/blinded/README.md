# Parcel Desk controlled blinded-input review

With the PR title and description withheld, DevGraph surfaced the missing required `insured` argument in all three breaking trials. The compatible proposal generated no findings in all three trials. One breaking trial yielded a carrier proposal that passed evidence verification by itself but was removed by the existing deduplication rule.

## Experimental setup

This supplementary experiment used the same published PRs, pinned heads, and verified Neo4j merge-base index as the [disclosed evaluation](../README.md).

| Revision | Git SHA |
| --- | --- |
| Indexed `main` and both merge bases | `e208ba88edd2983b5330a85102859ec294548460` |
| Breaking PR #1 head | `70fa3a1cdbe42bdc3474ac86aac2ba436b6bd637` |
| Compatible PR #2 head | `3e80de2463e7f2f88deeb839ed984b84f17a0a7d` |

The isolated harness called DevGraph's existing evidence collector, review generator, Gemini transport, parser, and verifier. Just before generation it removed only `pull_request.title` and `pull_request.description` from the input. It supplied no fixture execution results, expected finding, compatibility label, or additional review instructions. PR number, repository, immutable revisions, diff counts, source and test excerpts, and graph evidence were retained. GitHub reported zero checks and statuses for both heads. Neither PR was edited.

Before and during the experiment, the harness compared the live changed files, changed symbols, and impact paths with the saved disclosed impact records. The merge-base graph was verified for both PRs. The breaking input contained 13 source records and five paths. The compatible input contained 15 source records and five paths. The captured request was identical across the three trials within each PR.

Six separate calls ran in fixed PR order 1, 2, 2, 1, 1, 2, without retries, fallback, or prompt changes. Every call returned HTTP 200 and reported `gemini-3.5-flash-lite`. The request retained the production system instruction and response schema, temperature 0.1, and a 4,500-token output limit. [Protocol and implementation fingerprints](trials/protocol.json)

## Trial results

| Trial | PR | Accepted | Rejected or deduplicated | Severity and accepted paths |
| --- | --- | ---: | ---: | --- |
| [01](trials/01-pr-1/result.json) | Breaking | 1 | 0 | Critical. Checkout `P001` and carrier `P002`. |
| [02](trials/02-pr-2/result.json) | Compatible | 0 | 0 | No finding. |
| [03](trials/03-pr-2/result.json) | Compatible | 0 | 0 | No finding. |
| [04](trials/04-pr-1/result.json) | Breaking | 1 | 1 | Critical. Checkout `P001`. |
| [05](trials/05-pr-1/result.json) | Breaking | 1 | 0 | High. Checkout `P001` and carrier `P002`. |
| [06](trials/06-pr-2/result.json) | Compatible | 0 | 0 | No finding. |

Each accepted breaking finding identifies the required third argument and cites the head declaration at `parcel_desk/shipping/rates.py:6` (`E002)). Path `P001` is the direct call from `parcel_desk/checkout/orders.py:10` (`E005`). Path `P002` is the direct call from `parcel_desk/shipping/carriers.py:9` (`E007)). The independent audit matched numbered excerpts and quotations to Git and matched the supplied paths to both the saved impact analysis and Neo4j graph. [Independent audit](independent-audit.json)

In trial 04, Gemini produced separate checkout and carrier proposals anchored at the same changed line and category. Replay through the existing verifier accepted each proposal individually. Running the full list kept checkout and deduplicated carrier, so the defect surfaced but carrier evidence was absent from the accepted result. No blinded proposal failed standalone validation. No compatible proposal produced a finding. The trial 04 summary also grouped the indirect `shipment_total` caller with direct callers. Its actual path goes through `order_total`. Treat summaries as model prose and the accepted findings and paths as the evaluated evidence. [Trial 04 raw response](trials/04-pr-1/model-response.txt) · [Trial 04 verifier decisions](trials/04-pr-1/validation.json)

## Comparison with disclosed trials

| Measure | Disclosed | Blinded |
| --- | --- | --- |
| Breaking defect surfaced | 3 of 3 | 3 of 3 |
| Both direct caller paths present in accepted findings | 2 of 3 | 2 of 3 |
| Compatible trials with a finding | 0 of 3 | 0 of 3 |
| Rejected or deduplicated proposals | 1, cause unavailable in saved API response | 1, confirmed deduplication |
| Breaking severity | High in all 3 | Critical in 2, high in 1 |

The fixture supplies the code difference and caller evidence needed to describe this specific regression even after the title and description are removed. Severity varied between conditions. These are three repetitions on each of two known patches and one model configuration. This is an input-blinding control for disclosed PR metadata. Repository identity, PR number, pinned revisions, and source were visible to the model. The observations provide no general accuracy estimate or causal estimate of the effect of removing metadata.

## Reproduce and inspect

Each trial folder contains the exact transmitted request body without authentication headers, the model's raw returned text, the attempt status, the verified review result, and verifier decisions. The saved responses are the scheduled trials in order.

Run from the DevGraph root with its backend virtual environment, configured Gemini credentials, a GitHub credential helper, and the existing verified Neo4j index. Use a new output directory to preserve the original results.

```sh
PYTHONPATH=Backend Backend/.venv/bin/python docs/research/parcel-desk/blinded/run_experiment.py \
  --output docs/research/parcel-desk/blinded/replication
python3 docs/research/parcel-desk/blinded/audit_results.py docs/research/parcel-desk/blinded/trials
```
