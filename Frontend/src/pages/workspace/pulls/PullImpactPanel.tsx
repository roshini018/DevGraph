import { useState } from 'react';
import { seedNodeId, type DependencyEdge, type PullImpact, type PullRequest } from '../../../api/pullRequests';
import { PullImpactGraph } from './PullImpactGraph';
import type { DiffLineLocation, ReviewPath } from '../../../api/pullReview';
import { ReviewEmpty, ReviewError, ReviewLoading } from './PullRequestStates';
import { usePullResource, type ReviewState } from './usePullResource';

const button = 'rounded border border-line bg-raised px-2.5 py-1.5 text-xs hover:border-line-strong disabled:opacity-50';

const snapshotMessage: Record<PullImpact['snapshot']['status'], string> = {
  verified: 'Verified merge-base graph',
  legacy: 'Legacy graph without verified commit provenance. Candidate matches are available for inspection.',
  incompatible: 'The indexed revision or branch does not match the PR merge base.',
  not_indexed: 'This repository has no indexed graph.',
  unavailable: 'Graph snapshot unavailable.',
};

const verbs: Record<DependencyEdge['relationship'], string> = {
  CALLS: 'calls', INHERITS: 'inherits from', IMPORTS: 'imports',
};

export type DiffNavigation = (page: number, path: string, location?: DiffLineLocation) => void;

export function ReviewDependencyPath({ evidence, openDiff, dismiss }: {
  evidence: ReviewPath; openDiff: DiffNavigation; dismiss: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const { path } = evidence;
  const root = path.edges[0];
  if (!root) return null;
  const names = new Map(path.edges.map(edge => [edge.dependent.id, edge.dependent.name]));
  names.set(root.target, evidence.seed_name);
  return (
    <section aria-label="Review dependency path" className="m-3 overflow-hidden rounded border border-line">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface p-3 text-xs">
        <div>
          <h3 className="font-semibold">Dependency path from AI Review</h3>
          <p className="mt-1 text-muted">Verified at the review’s merge-base snapshot · {path.distance} {path.distance === 1 ? 'hop' : 'hops'}</p>
        </div>
        <button type="button" className={button} onClick={dismiss}>Show PR impact analysis</button>
      </div>
      <div className="grid xl:grid-cols-[minmax(0,1fr)_260px]">
        <PullImpactGraph seeds={[{
          id: path.seed_id, name: evidence.seed_name, kind: evidence.seed_kind,
          path: evidence.seed_path, page: evidence.seed_page, change: evidence.seed_change,
          mapping: 'verified', graph_id: root.target, symbol: null,
        }]} paths={[path]} highlight={path} selected={selected ?? evidence.affected_id} onSelect={setSelected} />
        <div className="border-t border-line bg-surface p-3 text-xs xl:border-l xl:border-t-0">
          <h4 className="font-semibold">Path evidence</h4>
          <ol className="my-3 space-y-2">
            {[...path.edges].reverse().map(edge => (
              <li key={`${edge.dependent.id}:${edge.target}`} className="break-words border-l border-slate pl-2">
                <code>{edge.dependent.name}</code> {verbs[edge.relationship]} <code>{names.get(edge.target)}</code>
                <p className="mt-1 break-all text-muted">{edge.dependent.path}{edge.line !== null ? `:${edge.line}` : ''}</p>
              </li>
            ))}
          </ol>
          <button type="button" className={button} onClick={() => openDiff(evidence.seed_page, evidence.seed_path)}>Open changed-file diff</button>
        </div>
      </div>
    </section>
  );
}

function ImpactResults({ result, openDiff }: { result: PullImpact; openDiff: DiffNavigation }) {
  const [seedFilter, setSeedFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [pathChoice, setPathChoice] = useState(0);

  const seeds = result.seeds.filter(seed => !seedFilter || seed.id === seedFilter);
  // Large PRs remain navigable through the selector without fitting hundreds of cards at once.
  const visibleSeeds = seeds.slice(0, 20);
  const seedIds = new Set(visibleSeeds.map(seed => seed.id));
  const affected = result.affected.flatMap(item => {
    const paths = item.paths.filter(path => seedIds.has(path.seed_id));
    return paths.length ? [{ ...item, paths }] : [];
  });
  const paths = affected.flatMap(item => item.paths);
  const selectedSeed = visibleSeeds.find(seed => seedNodeId(seed) === selected);
  const selectedAffected = affected.find(item => item.node.id === selected);
  const highlighted = selectedAffected?.paths[pathChoice] ?? selectedAffected?.paths[0];
  const seedForPath = result.seeds.find(seed => seed.id === highlighted?.seed_id);
  const pathNames = new Map(highlighted?.edges.map(edge => [edge.dependent.id, edge.dependent.name]));
  if (seedForPath?.graph_id) pathNames.set(seedForPath.graph_id, seedForPath.name);
  const select = (id: string) => {
    setSelected(id || null);
    setPathChoice(0);
  };
  const visibleNodes = new Map([
    ...visibleSeeds.map(seed => [seedNodeId(seed), { name: seed.name, path: seed.path }] as const),
    ...paths.flatMap(path => path.edges.map(edge => [edge.dependent.id, edge.dependent] as const)),
  ]);
  const needle = search.trim().toLowerCase();
  const matches = [...visibleNodes].filter(([, node]) =>
    needle && `${node.name} ${node.path}`.toLowerCase().includes(needle),
  ).slice(0, 8);
  const metrics = [
    ['Changed files', result.summary.changed_files],
    ['Detected symbols', result.summary.changed_symbols],
    ['Direct symbols', result.summary.direct_symbols],
    ['Indirect symbols', result.summary.indirect_symbols],
    ['Affected files', result.summary.affected_files],
    ['Unmapped symbols', result.summary.unmapped_symbols],
  ] as const;

  return (
    <div className="min-w-0 space-y-4 px-4 py-3">
      <div className={`rounded border p-3 text-xs ${result.snapshot.status === 'verified' ? 'border-green/40 bg-green-soft/40' : 'border-ember/35 bg-ember/5'}`}>
        <p className="font-semibold">{snapshotMessage[result.snapshot.status]}</p>
        {(result.snapshot.branch || result.snapshot.commit) && (
          <p className="mt-1 break-all font-mono text-muted">
            {result.snapshot.branch} {result.snapshot.commit?.slice(0, 12)}
            {result.snapshot.reference && ` · ${result.snapshot.reference.replace('_', ' ')}`}
          </p>
        )}
        <p className="mt-1 text-muted">{result.summary.analyzed_files} of {result.summary.changed_files} changed files analyzed. Paths show potential static dependencies.</p>
      </div>
      <dl className="grid grid-cols-2 overflow-hidden rounded border border-line sm:grid-cols-3 xl:grid-cols-6">
        {metrics.map(([label, value]) => (
          <div key={label} className="border border-line/50 bg-surface px-3 py-2">
            <dt className="text-[11px] text-muted">{label}</dt>
            <dd className="mt-1 font-mono text-lg" aria-label={value === null ? 'Unavailable' : undefined}>{value ?? '—'}</dd>
          </div>
        ))}
      </dl>
      {result.limitations.length > 0 && (
        <details className="rounded border border-line bg-surface px-3 py-2 text-xs">
          <summary className="cursor-pointer text-ember">Analysis limitations ({result.limitations.length})</summary>
          <ul className="mt-2 list-disc space-y-1 pl-4 text-muted">{result.limitations.map(item => <li key={item}>{item}</li>)}</ul>
        </details>
      )}
      {result.seeds.length === 0 ? (
        <ReviewEmpty message="No changed symbols or removed modules were available to visualize." />
      ) : (
        <div className="overflow-hidden rounded border border-line">
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface p-2">
            <select aria-label="Changed symbol" className={`${button} max-w-full`} value={seedFilter}
              onChange={event => { setSeedFilter(event.target.value); select(''); setSearch(''); }}>
              <option value="">All changes{result.seeds.length > 20 ? ' · first 20 shown' : ''}</option>
              {result.seeds.map(seed => <option key={seed.id} value={seed.id}>{seed.name} · {seed.change} · {seed.path}</option>)}
            </select>
            <label className="sr-only" htmlFor="pr-impact-search">Search impact nodes</label>
            <input id="pr-impact-search" className={`${button} min-w-0 flex-1`} value={search}
              placeholder="Search visible nodes" onChange={event => setSearch(event.target.value)} />
          </div>
          {needle && (
            <ul className="max-h-36 overflow-y-auto border-b border-line bg-raised text-xs">
              {matches.length ? matches.map(([id, node]) => (
                <li key={id}>
                  <button className="block w-full truncate px-3 py-1.5 text-left hover:bg-line" onClick={() => { select(id); setSearch(''); }}>
                    <span className="font-mono">{node.name}</span> <span className="text-muted">{node.path}</span>
                  </button>
                </li>
              )) : <li className="p-2 text-muted">No visible nodes match.</li>}
            </ul>
          )}
          <div className="grid min-w-0 xl:grid-cols-[minmax(0,1fr)_235px]">
            <PullImpactGraph key={seedFilter} seeds={visibleSeeds} paths={paths} highlight={highlighted} selected={selected} onSelect={select} />
            <aside className="max-h-[440px] overflow-auto border-t border-line bg-surface p-3 text-xs xl:border-l xl:border-t-0" aria-label="Impact node details">
              <h4 className="mb-2 font-semibold">Node details</h4>
              {!selected ? <p className="text-muted">Select a node to inspect its path.</p> : (
                <>
                  <p className="break-all font-mono font-semibold">{selectedSeed?.name ?? visibleNodes.get(selected)?.name}</p>
                  <p className="mt-1 break-all font-mono text-muted">{visibleNodes.get(selected)?.path}</p>
                  {selectedSeed && (
                    <>
                      <p className="mt-2 capitalize text-muted">{selectedSeed.change} · {selectedSeed.mapping === 'new' ? 'new declaration' : selectedSeed.mapping}</p>
                      <button className={`${button} mt-2`} onClick={() => openDiff(selectedSeed.page, selectedSeed.path)}>Open changed-file diff</button>
                    </>
                  )}
                  {highlighted && (
                    <div className="mt-3 space-y-2 border-t border-line pt-2">
                      <p className="font-semibold">{highlighted.distance === 1 ? 'Direct dependency' : `Indirect dependency · ${highlighted.distance} hops`}</p>
                      {(selectedAffected?.paths.length ?? 0) > 1 && (
                        <select aria-label="Dependency explanation" className={`${button} w-full`} value={pathChoice}
                          onChange={event => setPathChoice(Number(event.target.value))}>
                          {selectedAffected?.paths.map((path, index) => <option key={path.seed_id} value={index}>
                            {result.seeds.find(seed => seed.id === path.seed_id)?.name} · {path.distance}
                          </option>)}
                        </select>
                      )}
                      <ol className="space-y-2">
                        {[...highlighted.edges].reverse().map(edge => (
                          <li key={`${edge.dependent.id}:${edge.target}`} className="break-words border-l border-slate pl-2">
                            <code>{edge.dependent.name}</code> {verbs[edge.relationship]} <code>{pathNames.get(edge.target)}</code>
                            <p className="break-all text-muted">{edge.dependent.path}{edge.line !== null ? `:${edge.line}` : ''}</p>
                          </li>
                        ))}
                      </ol>
                      {seedForPath && <button className={button} onClick={() => openDiff(seedForPath.page, seedForPath.path)}>Open changed-file diff</button>}
                    </div>
                  )}
                </>
              )}
            </aside>
          </div>
        </div>
      )}
      <details open className="rounded border border-line bg-surface px-3 py-2 text-xs">
        <summary className="cursor-pointer font-semibold">Potentially affected files</summary>
        {result.affected_files.length === 0 ? <p className="mt-2 text-muted">
          {result.summary.affected_files === null ? 'Dependency results unavailable for this run.' : 'No dependent files reached within the analyzed graph and selected depth.'}
        </p> : (
          <ul className="mt-2 max-h-48 space-y-1 overflow-auto">
            {result.affected_files.map(path => (
              <li key={path} className="flex flex-wrap items-center justify-between gap-1 border-t border-line py-1.5">
                <code className="break-all">{path}</code>
                <button className={button} onClick={() => {
                  const item = result.affected.find(candidate => candidate.node.path === path);
                  const origin = item?.paths[0];
                  if (origin && item) { setSeedFilter(origin.seed_id); select(item.node.id); }
                }}>Focus</button>
              </li>
            ))}
          </ul>
        )}
      </details>
      <details className="rounded border border-line bg-surface px-3 py-2 text-xs">
        <summary className="cursor-pointer font-semibold">Changed-file coverage</summary>
        <ul className="mt-2 max-h-56 space-y-2 overflow-auto">
          {result.files.map(file => (
            <li key={file.path} className="border-t border-line pt-1.5">
              <button className="break-all text-left font-mono underline-offset-4 hover:underline" onClick={() => openDiff(file.page, file.path)}>{file.path}</button>
              <p className="mt-1 text-muted">{file.unsupported ? 'Unsupported' : file.analysis}{file.reason ? ` · ${file.reason}` : ''}</p>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export function PullImpactContent({ state, retry, openDiff, refresh }: {
  state: ReviewState<PullImpact>;
  retry: () => void;
  refresh?: () => void;
  openDiff: DiffNavigation;
}) {
  if (state.status === 'loading') return <ReviewLoading label="Analyzing pull request impact" />;
  if (state.status === 'error') return <ReviewError message={state.message} retry={retry} status={state.httpStatus} refresh={refresh} />;
  return <ImpactResults result={state.data} openDiff={openDiff} />;
}

export function PullImpactPanel({ root, pr, openDiff, refresh }: { root: string; pr: PullRequest; openDiff: DiffNavigation; refresh?: () => void }) {
  const [depth, setDepth] = useState(2);
  const [requestedDepth, setRequestedDepth] = useState<number | null>(null);
  const params = new URLSearchParams({ base_sha: pr.base.sha, head_sha: pr.head.sha, depth: String(requestedDepth) });
  const { state, retry } = usePullResource<PullImpact>(requestedDepth === null ? null : `${root}/impact?${params}`);
  return (
    <section aria-label="Impact Analysis">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface p-3">
        <label className="text-xs text-muted">Dependency depth{' '}
          <select value={depth} className={button} onChange={event => setDepth(Number(event.target.value))}>
            {[1, 2, 3, 4].map(level => <option key={level} value={level}>{level}</option>)}
          </select>
        </label>
        <button className={button} disabled={requestedDepth !== null && state.status === 'loading'}
          onClick={() => requestedDepth === depth ? retry() : setRequestedDepth(depth)}>
          {requestedDepth === null ? 'Run impact analysis' : 'Run again'}
        </button>
        {requestedDepth !== null && <span className="text-xs text-muted">Analysis depth {requestedDepth}</span>}
      </div>
      {requestedDepth === null ? <ReviewEmpty message="Run impact analysis to trace potential dependents of this PR." />
        : <PullImpactContent state={state} retry={retry} openDiff={openDiff} refresh={refresh} />}
    </section>
  );
}
