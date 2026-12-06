import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, ExternalLink, GitPullRequest, Search } from 'lucide-react';
import {
  pullRequestsUrl, revisionParams, type ChangedFile, type FileAnalysis, type FilePage,
  type PullFilter, type PullPage, type PullRequest, type PullStatus,
} from '../../api/pullRequests';
import { PullImpactPanel, ReviewDependencyPath } from './pulls/PullImpactPanel';
import { PullAIReviewPanel } from './pulls/PullAIReviewPanel';
import type { DiffLineLocation, ReviewPath } from '../../api/pullReview';
import { DiffStats, PullDiff } from './pulls/PullDiff';
import { ReviewEmpty, ReviewError, ReviewLoading } from './pulls/PullRequestStates';
import { usePullResource, type ReviewState } from './pulls/usePullResource';

const control = 'rounded-md border border-line bg-raised px-3 py-1.5 text-xs hover:border-line-strong disabled:opacity-40';
const statusColor: Record<PullStatus, string> = {
  open: 'text-green-bright bg-green/15',
  closed: 'text-[#F78C93] bg-danger/15',
  merged: 'text-slate bg-slate/15',
};

function Status({ status }: { status: PullStatus }) {
  return <span className={`rounded px-2 py-0.5 text-xs capitalize ${statusColor[status]}`}>{status}</span>;
}

function Pagination({ page, hasNext, go }: { page: number; hasNext: boolean; go: (page: number) => void }) {
  if (page === 1 && !hasNext) return null;
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-2 border-t border-line px-3 py-2 text-xs">
      <button type="button" className={control} disabled={page === 1} onClick={() => go(page - 1)} aria-label="Previous page"><ArrowLeft size={14} /></button>
      <span className="whitespace-nowrap text-muted">Page {page}</span>
      <button type="button" className={control} disabled={!hasNext} onClick={() => go(page + 1)} aria-label="Next page"><ArrowRight size={14} /></button>
    </nav>
  );
}

const graphMessages: Record<FileAnalysis['graph']['status'], string> = {
  unavailable: 'The knowledge graph is unavailable.',
  not_indexed: 'This repository has no indexed knowledge graph.',
  unknown_revision: 'The graph has no indexed commit recorded. Matching nodes are candidates.',
  incompatible: 'The indexed branch or commit differs from the PR comparison.',
  matched_revision: 'The graph snapshot matches a comparison commit.',
};

function Analysis({ root, pr, file, page, refresh }: { root: string; pr: PullRequest; file: ChangedFile; page: number; refresh: () => void }) {
  const [requested, setRequested] = useState(false);
  const params = revisionParams(pr, page);
  params.set('path', file.path);
  const { state, retry } = usePullResource<FileAnalysis>(requested ? `${root}/analysis?${params}` : null);
  return (
    <section aria-label="Changed symbols" className="border-t border-line bg-surface px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Changed symbols</h3>
        <button type="button" className={control} onClick={() => requested ? retry() : setRequested(true)}
          disabled={requested && state.status === 'loading'}>
          {requested && state.status === 'ready' ? 'Rerun symbol analysis' : 'Analyze file symbols'}
        </button>
      </div>
      {requested && state.status === 'loading' && <ReviewLoading label="Analyzing changed symbols" />}
      {requested && state.status === 'error' && <ReviewError message={state.message} retry={retry} status={state.httpStatus} refresh={refresh} />}
      {requested && state.status === 'ready' && (
        <div className="mt-3 space-y-2 text-xs">
          {state.data.message && <p role="status" className="text-ember">{state.data.message}</p>}
          <p className="text-muted">
            {graphMessages[state.data.graph.status]}{' '}
            {state.data.graph.branch && <span className="font-mono">{state.data.graph.branch} {state.data.graph.commit?.slice(0, 12)}</span>}
          </p>
          {state.data.graph.file_id && <p className="break-all font-mono text-muted">{state.data.graph.status === 'unknown_revision' ? 'Candidate graph file' : 'Graph file'} {state.data.graph.file_id}</p>}
          {state.data.diff_base_sha && <p className="font-mono text-muted">Comparison {state.data.diff_base_sha.slice(0, 12)} → {state.data.head_sha.slice(0, 12)}</p>}
          {state.data.status !== 'skipped' && state.data.symbols.length === 0 && <p className="text-muted">No changed symbols detected.</p>}
          {state.data.symbols.map((symbol, index) => {
            const loc = symbol.new ?? symbol.old;
            return (
              <details key={index} className="rounded border border-line bg-ide px-3 py-2">
                <summary className="cursor-pointer">
                  <span className="ml-1 capitalize text-muted">{symbol.status} {loc?.kind}</span>{' '}
                  <code>{loc?.parent && `${loc.parent}.`}{loc?.name}</code>
                </summary>
                <div className="mt-2 space-y-1 break-all font-mono text-muted">
                  {([['Before', symbol.old], ['After', symbol.new]] as const).map(([label, location]) => location && (
                    <p key={label}>{label} · {location.path} · lines {location.start_line}–{location.end_line} · {location.commit.slice(0, 12)}</p>
                  ))}
                  <p>{symbol.graph_id
                    ? `${state.data.graph.status === 'unknown_revision' ? 'Graph candidate' : 'Graph node'} ${symbol.graph_id}`
                    : state.data.graph.indexed_side ? 'No graph node matched.' : 'No graph mapping available.'}</p>
                </div>
              </details>
            );
          })}
        </div>
      )}
    </section>
  );
}

function PullFiles({ root, pr, initial, refresh }: { root: string; pr: PullRequest; refresh: () => void; initial: { page: number; path: string; location?: DiffLineLocation } }) {
  const [selection, setSelection] = useState(initial);
  const { page, path } = selection;
  const { state, retry } = usePullResource<FilePage>(`${root}/files?${revisionParams(pr, page)}`);
  if (state.status === 'loading') return <ReviewLoading label="Loading changed files" />;
  if (state.status === 'error') return <ReviewError message={state.message} retry={retry} status={state.httpStatus} refresh={refresh} />;
  const file = state.data.items.find((item) => item.path === path) ?? state.data.items[0];

  return (
    <div className="grid min-w-0 items-start border-t border-line lg:grid-cols-[230px_minmax(0,1fr)]">
      <aside aria-label="Changed files" className="min-w-0 border-b border-line bg-surface lg:sticky lg:top-0 lg:border-b-0 lg:border-r">
        <h3 className="border-b border-line px-3 py-2 text-xs font-semibold">Changed files</h3>
        {state.data.limited && <p className="px-3 py-2 text-xs text-ember">GitHub did not return the full file list.</p>}
        <div className="max-h-32 overflow-y-auto lg:max-h-[65vh]">
          {state.data.items.map((item) => (
            <button key={item.path} type="button" aria-pressed={item.path === file?.path}
              className={`flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left text-xs hover:bg-raised ${item.path === file?.path ? 'bg-raised' : ''}`}
              onClick={() => setSelection({ page, path: item.path })}>
              <span className="shrink-0 font-mono text-muted" title={item.github_status} aria-label={item.github_status}>{item.github_status[0].toUpperCase()}</span>
              <span className="min-w-0 flex-1 break-all font-mono">{item.path}</span>
            </button>
          ))}
        </div>
        <Pagination page={page} hasNext={state.data.has_next} go={(next) => setSelection({ page: next, path: '' })} />
      </aside>
      {file ? (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raised px-4 py-2">
            <p className="min-w-0 break-all font-mono text-xs">
              {file.previous_path && <span className="text-muted">{file.previous_path} → </span>}{file.path}
              <span className="ml-2 text-muted">({file.status === 'unsupported' ? file.github_status : file.status})</span>
            </p>
            <DiffStats additions={file.additions} deletions={file.deletions} />
          </div>
          <Analysis key={JSON.stringify([page, file.path])} root={root} pr={pr} file={file} page={page} refresh={refresh} />
          <PullDiff file={file} location={file.path === selection.path ? selection.location : undefined} />
        </div>
      ) : <ReviewEmpty message="No changed files on this page." />}
    </div>
  );
}

function PullDetail({ repoId, number }: { repoId: string; number: number }) {
  const root = pullRequestsUrl(repoId, number);
  const { state, retry } = usePullResource<PullRequest>(root);
  const [tab, setTab] = useState<'files' | 'impact' | 'review'>('files');
  const [diff, setDiff] = useState<{ page: number; path: string; location?: DiffLineLocation; visit?: number }>({ page: 1, path: '' });
  const [reviewPath, setReviewPath] = useState<ReviewPath | null>(null);
  const openDiff = (page: number, path: string, diffLocation?: DiffLineLocation) => {
    setDiff(previous => ({ page, path, location: diffLocation, visit: (previous.visit ?? 0) + 1 }));
    setTab('files');
  };
  if (state.status === 'loading') return <ReviewLoading label="Loading pull request" />;
  if (state.status === 'error') return <ReviewError message={state.message} retry={retry} status={state.httpStatus} />;
  const pr = state.data;

  return (
    <>
      <header className="space-y-3 bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-xs text-muted"><Status status={pr.status} /> #{pr.number} · {pr.author ?? 'Unknown author'}</span>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={control} onClick={retry}>Refresh PR</button>
            <a className={`${control} inline-flex items-center gap-1.5`} href={pr.url} target="_blank" rel="noopener noreferrer">
              Open on GitHub <ExternalLink size={13} />
            </a>
          </div>
        </div>
        <h2 className="break-words text-xl font-semibold tracking-tight">{pr.title}</h2>
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
          <span className="break-all font-mono">
            <span title={pr.head.sha}>{pr.head.ref}</span> → <span title={pr.base.sha}>{pr.base.ref}</span>
          </span>
          <span>{pr.changed_files} changed {pr.changed_files === 1 ? 'file' : 'files'}</span>
          <DiffStats additions={pr.additions} deletions={pr.deletions} />
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer text-xs text-muted">Description</summary>
          <p className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-sm text-muted">{pr.description || 'No description provided.'}</p>
        </details>
      </header>
      <nav aria-label="Pull request views" className="flex flex-wrap gap-1 border-y border-line bg-surface px-3 py-2">
        <button className={control} aria-pressed={tab === 'files'} onClick={() => setTab('files')}>Files changed</button>
        <button className={control} aria-pressed={tab === 'impact'} onClick={() => { setReviewPath(null); setTab('impact'); }}>Impact Analysis</button>
        <button className={control} aria-pressed={tab === 'review'} onClick={() => setTab('review')}>AI Review</button>
      </nav>
      <div hidden={tab !== 'files'}>
        <PullFiles key={JSON.stringify([pr.base.sha, pr.head.sha, diff])} root={root} pr={pr} initial={diff} refresh={retry} />
      </div>
      <div hidden={tab !== 'impact'}>
        {reviewPath && <ReviewDependencyPath key={reviewPath.id} evidence={reviewPath} openDiff={openDiff} dismiss={() => setReviewPath(null)} />}
        <div hidden={reviewPath !== null}>
          <PullImpactPanel key={`${pr.base.sha}:${pr.head.sha}`} root={root} pr={pr} openDiff={openDiff} refresh={retry} />
        </div>
      </div>
      <div hidden={tab !== 'review'}>
        <PullAIReviewPanel key={`${pr.base.sha}:${pr.head.sha}`} root={root} pr={pr} openDiff={openDiff} refresh={retry}
          openPath={(path) => { setReviewPath(path); setTab('impact'); }} />
      </div>
    </>
  );
}

export function PullListContent({ state, retry, selected, select }: {
  state: ReviewState<PullPage>; retry: () => void; selected: number | null; select: (number: number) => void;
}) {
  if (state.status === 'loading') return <ReviewLoading label="Loading pull requests" />;
  if (state.status === 'error') return <ReviewError message={state.message} retry={retry} status={state.httpStatus} />;
  if (state.data.items.length === 0) return <ReviewEmpty message="No pull requests on this page." />;
  return (
    <ul>
      {state.data.items.map((pr) => (
        <li key={pr.number} className="border-b border-line">
          <button type="button" onClick={() => select(pr.number)} aria-pressed={selected === pr.number}
            className={`flex w-full flex-col gap-2 border-l-2 px-3 py-3 text-left hover:bg-raised ${selected === pr.number ? 'border-l-green bg-raised' : 'border-l-transparent'}`}>
            <span className="line-clamp-2 break-words text-sm font-medium"><span className="mr-1 font-mono text-xs text-muted">#{pr.number}</span> {pr.title}</span>
            <span className="flex w-full flex-wrap items-center gap-2 text-xs text-muted">
              <Status status={pr.status} />
              <span>{pr.author ?? 'Unknown author'}</span>
              <time dateTime={pr.updated_at} title={`Updated ${new Date(pr.updated_at).toLocaleString()}`}>
                {new Date(pr.updated_at).toLocaleDateString()}
              </time>
              <span className="ml-auto"><DiffStats additions={pr.additions} deletions={pr.deletions} /></span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function PullReview({ repoId }: { repoId: string }) {
  const [input, setInput] = useState('');
  const [filters, setFilters] = useState<{ q: string; status: PullFilter; page: number }>({ q: '', status: 'all', page: 1 });
  const [selected, setSelected] = useState<number | null>(null);
  const params = new URLSearchParams({ ...filters, page: String(filters.page) });
  const { state, retry } = usePullResource<PullPage>(`${pullRequestsUrl(repoId)}?${params}`);

  return (
    <div className="flex h-full min-w-0 select-text flex-col">
      <header className="flex items-center gap-2.5 border-b border-line bg-surface px-4 py-3">
        <GitPullRequest className="text-green-bright" size={17} aria-hidden="true" />
        <h1 className="text-sm font-semibold">Pull requests</h1>
        <span className="truncate font-mono text-xs text-muted">{repoId}</span>
      </header>
      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[clamp(260px,29%,360px)_minmax(0,1fr)] md:grid-rows-1">
        <aside aria-label="Pull requests" className="flex max-h-[min(32dvh,16rem)] min-h-0 min-w-0 flex-col border-b border-line bg-surface md:max-h-none md:border-b-0 md:border-r">
          <form className="flex flex-wrap gap-2 border-b border-line p-3" onSubmit={(event) => {
            event.preventDefault();
            setFilters({ ...filters, q: input.trim(), page: 1 });
          }}>
            <div className="flex min-w-0 flex-1">
              <input aria-label="Search pull requests" placeholder="Title, description or #"
                className="min-w-0 flex-1 rounded-l-md border border-line bg-ide px-2 py-1.5 text-xs"
                maxLength={120} value={input} onChange={(event) => setInput(event.target.value)} />
              <button className={`${control} rounded-l-none border-l-0 px-2`} aria-label="Search" type="submit"><Search size={14} /></button>
            </div>
            <select aria-label="Pull request status" value={filters.status} className={control}
              onChange={(event) => setFilters({ ...filters, status: event.target.value as PullFilter, page: 1 })}>
              <option value="all">All statuses</option>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
              <option value="merged">Merged</option>
            </select>
          </form>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {state.status === 'ready' && state.data.limited && <p className="p-3 text-xs text-ember">GitHub search returned limited results.</p>}
            <PullListContent state={state} retry={retry} selected={selected} select={setSelected} />
          </div>
          {state.status === 'ready' && <Pagination page={filters.page} hasNext={state.data.has_next}
            go={(page) => setFilters({ ...filters, page })} />}
        </aside>
        <section aria-label="Pull request detail" className="min-h-0 min-w-0 overflow-auto bg-ide">
          {selected === null ? <ReviewEmpty message="Select a pull request to inspect its changes." />
            : <PullDetail key={selected} repoId={repoId} number={selected} />}
        </section>
      </div>
    </div>
  );
}

export function PullReviewPage() {
  const { repoId = '' } = useParams<{ repoId: string }>();
  if (!repoId.includes('/') || repoId === 'acme/my-store') {
    return <ReviewEmpty message="Connect a GitHub repository to view pull requests." />;
  }
  return <PullReview key={repoId} repoId={repoId} />;
}
