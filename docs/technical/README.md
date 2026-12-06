# DevGraph technical handover

DevGraph addresses cross-file code understanding in GitHub repositories. The implemented contributions are a repository-scoped source dependency graph, hybrid code retrieval, revision-compatible PR impact analysis, and an AI review pipeline whose citations and dependency paths can be checked independently.

| Document | Contents |
| --- | --- |
| [System architecture and modules](architecture.md) | Components, boundaries, request flow, and implemented feature inventory |
| [Database and graph schema](data-model.md) | Neo4j labels and edges, provenance, Qdrant, local files, and data sensitivity |
| [API endpoint inventory](api.md) | Routes, methods, request parameters, and access conditions |
| [Algorithms and PR methodology](workflows.md) | Indexing, retrieval, changed symbols, traversal, review evidence and validation |
| [Testing, evaluation, and limitations](evaluation.md) | Final tests, disclosed and blinded runs, observed failures, and viva discussion |
| [Git and release preparation](release.md) | Secret and data audit, proposed commit groups, publication gates |

Start with the [setup and demonstration instructions](../../README.md) and [consolidated research summary](../research/RESEARCH_SUMMARY.md). The [Parcel Desk guide](../../demo/parcel-desk/README.md), [GitHub-connected results](../research/parcel-desk/README.md), [blinded-input experiment](../research/parcel-desk/blinded/README.md), and [browser polish checks](../presentation/production-polish/README.md) retain the evidence behind the summary.

For the viva, demonstrate the difference between a changed declaration, an affected caller discovered through graph traversal, and a validated AI finding. Then compare both PRs. They produce similar baseline impact paths, but one requires a new argument and the other preserves call compatibility.
