# DevGraph production polish verification

The browser smoke tests used real-mode DevGraph, the public [Parcel Desk repository](https://github.com/roshini018/parcel-desk-demo), and the existing Neo4j index of `main` at `e208ba88edd2983b5330a85102859ec294548460`. The repository and both PRs retained their published revisions. The backend was exercised with the actual GitHub credential in a temporary local DevGraph session. Fault injections were isolated from successful captures.

## Defects corrected

- Architecture labels rendered literal Mermaid escapes around file names and counts. Labels now use a single escaping pass. **Fit to screen** uses intrinsic diagram dimensions and remains stable on repeated clicks. The diagram renderer stays mounted after a render error so retry can replace the failed rendering.
- The workspace header clipped at 390 px. It now wraps its tabs onto a separate row at small widths, and the mobile explorer opens over the workspace. The full assistant no longer opens a second pair of workspace sidebars. Compact assistant citations open the source file at the cited line.
- File and file-tree failures now show working retries. Source loading is keyed by repository and file, and citation scrolling waits until the destination content has loaded. A stale file response cannot replace the active file.
- Switching from PR Review to Graph and back preserves the active PR, diff, impact analysis, and generated review within the same repository session. Revision-bound panels still reset when the revision changes. Expired PR authorization offers GitHub connection, and a stale AI, symbol, or impact analysis can refresh the PR.
- Logout waits for server invalidation. Failures are shown in the initiating UI. Unindexed repositories show **Import** and avoid a misleading running status. Public registration now reports an existing index from Neo4j even on an empty local registry.
- Indexing status shows a retryable status error, stops polling terminal states, and uses the selected repository's branch when available. Removed static engine and timing labels that were unrelated to the observed index run.
- Lazy-loading the graph, architecture renderer, impact view, and PR workspace reduced the Vite entry chunk from **1,241.00 kB** to **546.42 kB** minified, and from **356.45 kB** to **147.71 kB** gzip in the final measured build. Vite still warns about the entry chunk and a 662.08 kB on-demand Mermaid dependency. These are build sizes. Browser load times were outside the measurement.

## Browser and backend verification

| Check | Result |
| --- | --- |
| Landing, connection, repository overview | Public registration and workspace navigation succeeded. Initial overview inspection reproduced the existing-index status defect. After the fix, a clean local registry returned the actual ready state and eight indexed files. |
| GitHub OAuth and sign-out | Chrome followed the real authorize redirect with OAuth state. Provider login and callback completion were outside the automated run. The authenticated browser flow used a locally seeded session with a real GitHub credential. After sign-out, the session endpoint returned unauthenticated and protected navigation returned to Connect. |
| Private authorization | Backend authorization tests ran. No private repository contents were used as a live test fixture. |
| Indexing | Inspected the existing ready index and the pinned merge-base verification. No replacement index or destructive database operation was performed during this pass. |
| Architecture, dependency graph, and source | Verified rendered labels, repeated fit, search, selection, source loading and citation-to-file navigation. |
| Repository assistant | A live response returned five citations and DevGraph marked it verified. |
| PR review | Actual GitHub diffs and changed symbols loaded. The depth-2 impact graph was verified against the merge base. Live Gemini `gemini-3.5-flash-lite` returned one location-validated finding with checkout and carrier paths, zero rejected proposals. Exact diff and dependency navigation worked, and the result survived a workspace-tab round trip. |
| Browser failure recovery | Injected file-tree and file errors showed retry and recovered against the live backend. An injected stale PR response offered PR refresh. An injected provider error showed retry. A real unauthenticated review offered GitHub connection. |
| Neo4j outage | Isolated app instance with an unreachable Neo4j endpoint returned HTTP 503 for graph and statistics. The impact endpoint returned HTTP 200 with snapshot status `unavailable`. |
| Qdrant outage | Isolated app instance with an unreachable Qdrant endpoint returned HTTP 200 from the assistant with four verified citations through the remaining retrieval path. |
| Unindexed, incompatible, incomplete and changed-revision cases | Backend and frontend tests exercised unavailable or incompatible graph snapshots, partial coverage, rate limits, changed GitHub revisions, and provider failure. |

[Browser checks](browser-checks.json) · [Overview recheck](overview-check.json) · [Live review response](live-review.json)

## Verification commands

- Backend `pytest -q` equivalent via `pytest.main(["-q"])` with the local crashing `readline` extension disabled, **225 passed, 1 intentionally skipped**. The increase from 217 reflects seven previously added PR citation and schema cases and one new existing-index registration regression.
- Frontend `npm test`, **65 passed**, up from 63 with new Mermaid escaping and expired-session recovery tests.
- `npm run lint`, `tsc -b --pretty false`, and `npm run build` passed. Vite's measured chunk-size warning remains.

## Screenshots

Captured at 3840 × 2400 with actual Parcel Desk data. The public repository overview has the signed-in account badge redacted. The original is retained locally and ignored by Git.

| View | Screenshot |
| --- | --- |
| Repository overview | [Repositories](screenshots/01-repository-overview.png) |
| Indexing | [Ready index](screenshots/02-indexing-ready.png) |
| Graphs | [Architecture](screenshots/03-architecture.png) · [Dependency graph](screenshots/04-dependency-graph.png) |
| Source and assistant | [Code explorer](screenshots/05-code-explorer.png) · [Live Q&A with citations](screenshots/06-assistant-citations.png) |
| PR inspection | [PR list](screenshots/07-pull-request-list.png) · [Changed-file diff](screenshots/08-changed-file-diff.png) · [Changed symbols](screenshots/09-changed-symbols.png) |
| Review | [Cross-file impact](screenshots/10-cross-file-impact.png) · [Validated AI finding](screenshots/11-ai-review-validated-evidence.png) · [Review dependency path](screenshots/12-review-dependency-path.png) |
