import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, GitBranch, ScanLine, ShieldCheck } from 'lucide-react';
import { PullRequestError, type PullRequest } from '../../../api/pullRequests';
import {
  categories, filterFindings, generatePullReview, severities, sourceUrl,
  type PullReviewResult, type ReviewFinding, type ReviewPath, type Severity,
} from '../../../api/pullReview';
import type { DiffNavigation } from './PullImpactPanel';
import { ReviewEmpty, ReviewError, ReviewLoading } from './PullRequestStates';

const button = 'inline-flex min-h-8 items-center gap-1.5 rounded border border-line bg-raised px-2.5 text-xs hover:border-line-strong disabled:opacity-50';
const tints: Record<Severity, string> = {
  critical: 'border-danger/50 bg-danger/15 text-[#F78C93]',
  high: 'border-terracotta/50 bg-terracotta/10 text-[#F4A38A]',
  medium: 'border-ember/40 bg-ember/10 text-ember',
  low: 'border-slate/40 bg-slate/10 text-slate',
  informational: 'border-line bg-raised text-muted',
};
const snapshot = {
  verified: 'Verified merge base',
  legacy: 'Legacy snapshot',
  incompatible: 'Incompatible snapshot',
  not_indexed: 'Repository not indexed',
  unavailable: 'Graph unavailable',
};

export function ReviewFindingCard({ result, finding, openDiff, openPath }: {
  result: PullReviewResult;
  finding: ReviewFinding;
  openDiff: DiffNavigation;
  openPath: (path: ReviewPath) => void;
}) {
  const locations = new Map(result.evidence.map(entry => [entry.id, entry]));
  const paths = result.paths.filter(path => finding.path_ids.includes(path.id));
  const diff = () => openDiff(finding.diff_page, finding.diff_path, { side: finding.diff_side, line: finding.diff_line });
  return (
    <details className="group rounded border border-line bg-surface">
      <summary className="cursor-pointer px-3 py-2.5">
        <span className="ml-1 inline-flex max-w-full flex-wrap items-center gap-2 align-middle">
          <span className={`rounded border px-1.5 py-0.5 text-[11px] capitalize ${tints[finding.severity]}`}>{finding.severity}</span>
          <span className="text-sm font-semibold">{finding.title}</span>
          <span className="text-[11px] text-muted">{categories[finding.category]}</span>
        </span>
        <span className="mt-1 block break-all pl-4 font-mono text-[11px] text-muted">{finding.file_path}:{finding.start_line}</span>
      </summary>
      <div className="space-y-3 border-t border-line p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1 text-sage"><ShieldCheck size={13} /> Evidence location validated</span>
          <span className="text-muted">Potential issue · developer confirmation needed</span>
        </div>
        <p className="whitespace-pre-wrap break-words">{finding.explanation}</p>
        <dl className="space-y-2">
          <div><dt className="text-xs font-semibold text-muted">Potential consequence</dt><dd className="mt-1 whitespace-pre-wrap break-words">{finding.consequence}</dd></div>
          <div><dt className="text-xs font-semibold text-muted">Suggested correction</dt><dd className="mt-1 whitespace-pre-wrap break-words">{finding.resolution}</dd></div>
        </dl>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={diff}><ScanLine size={13} /> Open diff at line {finding.diff_line}</button>
          <a className={button} target="_blank" rel="noopener noreferrer" href={sourceUrl(result.repo_id, finding.revision, finding.file_path, finding.start_line, finding.end_line)}>
            <ArrowUpRight size={13} /> {finding.affected_symbol ? `Open source for ${finding.affected_symbol}` : 'Open source'}
          </a>
          {paths.map(path => <button type="button" key={path.id} className={button} onClick={() => openPath(path)}>
            <GitBranch size={13} /> View dependency path · {path.path.distance} {path.path.distance === 1 ? 'hop' : 'hops'}
          </button>)}
        </div>
        {finding.citations.map((citation, index) => {
          const evidence = locations.get(citation.evidence_id);
          if (!evidence) return null;
          const changed = evidence.changed_lines.some(line => citation.start_line <= line && line <= citation.end_line);
          return (
            <details key={`${evidence.id}:${index}`} className="rounded border border-line bg-ide text-xs">
              <summary className="cursor-pointer break-all px-2.5 py-2 font-mono">
                {evidence.path}:{citation.start_line}–{citation.end_line}{' '}
                <span className="font-sans text-muted">{evidence.side === 'base' ? 'Merge base' : 'Head'} · {changed ? 'Changed lines' : 'Revision context'}</span>
              </summary>
              <pre className="overflow-auto whitespace-pre border-y border-line px-3 py-2 leading-5"><code>{citation.quote}</code></pre>
              <a className="inline-flex items-center gap-1 px-2.5 py-2 text-slate" target="_blank" rel="noopener noreferrer"
                href={sourceUrl(result.repo_id, evidence.revision, evidence.path, citation.start_line, citation.end_line)}>
                Inspect {evidence.symbol || 'source'} on GitHub <ArrowUpRight size={12} />
              </a>
            </details>
          );
        })}
      </div>
    </details>
  );
}

export function ReviewResults({ result, openDiff, openPath }: {
  result: PullReviewResult;
  openDiff: DiffNavigation;
  openPath: (path: ReviewPath) => void;
}) {
  const [severity, setSeverity] = useState('');
  const [category, setCategory] = useState('');
  const [file, setFile] = useState('');
  const [search, setSearch] = useState('');
  const files = [...new Set(result.findings.map(finding => finding.file_path))].sort();
  const findings = filterFindings(result.findings, severity, category, file, search);
  const checks = Object.entries(result.checks.checks ?? {});
  return (
    <div className="space-y-3 p-4">
      <div className="rounded border border-line bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <h3 className="font-semibold">AI review summary</h3>
          <span className="break-all font-mono text-muted">{result.provider === 'gemini' ? 'Google Gemini' : 'OpenAI'} · {result.model}</span>
        </div>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm">{result.summary}</p>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <span>{result.coverage.reviewed_files.length} of {result.coverage.changed_files} changed files reviewed</span>
          <span>{result.coverage.changed_symbols} detected symbols</span>
          <span>{snapshot[result.graph.status]}</span>
          {result.coverage.partial && <span className="text-ember">Partial coverage</span>}
          {checks.length > 0 && <span>Head checks · {checks.map(([status, count]) => `${count} ${status.replaceAll('_', ' ')}`).join(', ')}</span>}
          {Boolean(result.checks.statuses_count) && <span>Commit status · {result.checks.combined_status}</span>}
          {result.checks.checks === null && result.checks.statuses_count === null && <span>Head CI metadata unavailable</span>}
          {result.checks.checks && checks.length === 0 && result.checks.statuses_count === 0 && <span>No CI results reported for this head</span>}
        </div>
        <details className="mt-3 border-t border-line pt-2 text-xs">
          <summary className="cursor-pointer text-muted">Review coverage and limitations</summary>
          <ul className="mt-2 list-disc space-y-1 pl-4 text-muted">
            <li>{result.coverage.inspected_files} files inspected · {result.coverage.affected_sources} affected source excerpts · {result.coverage.test_sources} test excerpts</li>
            {result.limitations.map(item => <li key={item}>{item}</li>)}
          </ul>
          <p className="mt-2 break-words font-mono text-muted">Head {result.head_sha.slice(0, 12)} · {new Date(result.generated_at).toLocaleString()}</p>
        </details>
      </div>
      <div className="flex flex-wrap gap-1.5" aria-label="Findings by severity">
        {severities.map(level => (
          <button type="button" key={level} aria-pressed={severity === level} onClick={() => setSeverity(severity === level ? '' : level)}
            className={`rounded border px-2 py-1 text-xs capitalize ${tints[level]} ${severity === level ? 'ring-1 ring-current' : ''}`}>
            {level} <span className="ml-0.5 font-mono">{result.findings.filter(finding => finding.severity === level).length}</span>
          </button>
        ))}
      </div>
      {result.findings.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <input aria-label="Search review findings" className={`${button} min-w-[10rem] flex-1`} value={search}
            onChange={event => setSearch(event.target.value)} placeholder="Search findings" />
          <select aria-label="Finding category" className={button} value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">All categories</option>
            {Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <select aria-label="Finding file" className={`${button} max-w-full`} value={file} onChange={event => setFile(event.target.value)}>
            <option value="">All files</option>
            {files.map(path => <option key={path} value={path}>{path}</option>)}
          </select>
        </div>
      )}
      {findings.length ? findings.map(finding => (
        <ReviewFindingCard key={finding.id} result={result} finding={finding} openDiff={openDiff} openPath={openPath} />
      )) : (
        <ReviewEmpty message={result.findings.length
          ? 'No findings match the selected filters.'
          : 'No actionable findings were identified in the reviewed evidence.'} />
      )}
    </div>
  );
}

export function PullAIReviewPanel({ root, pr, openDiff, openPath, refresh }: {
  root: string; pr: PullRequest; openDiff: DiffNavigation; openPath: (path: ReviewPath) => void; refresh?: () => void;
}) {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; status?: number } | null>(null);
  const [result, setResult] = useState<PullReviewResult | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function generate() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(null);
    try {
      const response = await generatePullReview(root, pr, controller.signal);
      if (controller.signal.aborted) return;
      if (response.base_sha !== pr.base.sha || response.head_sha !== pr.head.sha || response.number !== pr.number) {
        setResult(null);
        setError({ message: 'The review revision changed. Refresh the pull request and try again.', status: 409 });
      } else {
        setResult(response);
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (reason instanceof PullRequestError && [401, 403, 404, 409].includes(reason.status)) setResult(null);
        setError({ message: reason instanceof Error ? reason.message : 'Could not generate the review.',
          status: reason instanceof PullRequestError ? reason.status : undefined });
      }
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <section aria-label="AI Review" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-3">
        <p className="max-w-[64ch] text-xs text-muted">
          Generating a review sends selected source excerpts and PR metadata to the configured external model provider, Google Gemini or OpenAI. GitHub sign-in is required.
        </p>
        <button type="button" className={`${button} border-green/60 text-green-bright`} disabled={busy} onClick={() => void generate()}>
          {result ? 'Regenerate Review' : 'Generate Review'}
        </button>
      </div>
      {busy && <ReviewLoading label="Collecting evidence and generating the review" />}
      {error && <ReviewError message={error.message} status={error.status} refresh={refresh} retry={() => void generate()} />}
      {result && <ReviewResults key={result.generated_at} result={result} openDiff={openDiff} openPath={openPath} />}
    </section>
  );
}
