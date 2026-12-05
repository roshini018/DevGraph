import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  GitPullRequest,
  GitBranch,
  ExternalLink,
  AlertTriangle,
  AlertCircle,
  Info,
  Sparkles,
  FileCode,
  ShieldAlert,
  Route,
  Network,
  RefreshCw,
  CheckCircle2,
  Loader2,
  Box,
} from 'lucide-react';
import { listPullRequests, reviewPullRequest } from '../../api/client';
import type { PullRequestSummary, PRReviewResult } from '../../types/api';
import { useAppStore } from '../../store/useAppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { RiskPill } from '../../components/ui/RiskPill';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { EmptyState } from '../../components/ui/EmptyState';

export const PRReviewPage: React.FC = () => {
  const { repoId: rawRepoId = 'my-store' } = useParams<{ repoId: string }>();
  const repoId = decodeURIComponent(rawRepoId);
  const navigate = useNavigate();

  const { openFile, setImpactTargets, addMessage, setRightOpen } = useAppStore();

  const [pulls, setPulls] = useState<PullRequestSummary[]>([]);
  const [loadingPulls, setLoadingPulls] = useState(true);
  const [pullsError, setPullsError] = useState<string | null>(null);
  const [stateFilter, setStateFilter] = useState<'all' | 'open' | 'closed'>('all');

  const [selectedPR, setSelectedPR] = useState<number | null>(null);
  const [customPrInput, setCustomPrInput] = useState('');
  const [depth, setDepth] = useState<number>(3);

  const [review, setReview] = useState<PRReviewResult | null>(null);
  const [loadingReview, setLoadingReview] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'findings' | 'files' | 'impact'>('findings');

  const runReview = async (prNumber: number, reviewDepth = depth) => {
    setSelectedPR(prNumber);
    setLoadingReview(true);
    setReviewError(null);
    try {
      const res = await reviewPullRequest(repoId, prNumber, reviewDepth);
      setReview(res);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Failed to analyze PR #${prNumber}`;
      setReviewError(msg);
      setReview(null);
    } finally {
      setLoadingReview(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    setLoadingPulls(true);
    setPullsError(null);
    setReview(null);
    setSelectedPR(null);

    listPullRequests(repoId, stateFilter)
      .then(res => {
        if (!mounted) return;
        setPulls(res.pulls);
        if (res.pulls.length > 0) {
          runReview(res.pulls[0].number, depth);
        }
      })
      .catch(err => {
        if (mounted) {
          setPullsError(err instanceof Error ? err.message : 'Failed to load Pull Requests');
        }
      })
      .finally(() => {
        if (mounted) setLoadingPulls(false);
      });

    return () => {
      mounted = false;
    };
  }, [repoId, stateFilter]);

  const handleOpenInCode = (file: string, line: number) => {
    openFile(file, line, line + 5);
    navigate(`/w/${encodeURIComponent(repoId)}`);
  };

  const handleCheckImpact = (target: string) => {
    setImpactTargets([target]);
    navigate(`/w/${encodeURIComponent(repoId)}/impact?target=${encodeURIComponent(target)}`);
  };

  const handleTraceConnections = (source: string) => {
    navigate(`/w/${encodeURIComponent(repoId)}/connections?source=${encodeURIComponent(source)}`);
  };

  const handleAskAIAboutPR = () => {
    if (!review) return;
    addMessage({
      sender: 'user',
      content: `Review PR #${review.pr.number} ("${review.pr.title}") in ${repoId} focusing on ${review.modified_symbols
        .slice(0, 5)
        .map(s => s.name)
        .join(', ') || review.changed_files.map(f => f.filename).slice(0, 3).join(', ')}.`,
    });
    setRightOpen(true);
  };

  const renderSeverityBadge = (sev: string) => {
    if (sev === 'critical') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-danger/15 text-danger border border-danger/30 text-[10px] font-mono font-bold uppercase">
          <AlertCircle className="w-3 h-3" />
          Critical
        </span>
      );
    }
    if (sev === 'warning') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-ember/15 text-ember border border-ember/30 text-[10px] font-mono font-bold uppercase">
          <AlertTriangle className="w-3 h-3" />
          Warning
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-raised text-muted border border-line text-[10px] font-mono font-bold uppercase">
        <Info className="w-3 h-3" />
        Info
      </span>
    );
  };

  const renderPatchLines = (patch: string) => {
    if (!patch) {
      return <div className="text-xs font-mono text-subtle italic">Binary or empty diff</div>;
    }
    return (
      <pre className="p-3 rounded bg-ide border border-line font-mono text-[11px] overflow-x-auto leading-relaxed">
        {patch.split('\n').map((line, i) => {
          let cls = 'text-muted';
          if (line.startsWith('+') && !line.startsWith('+++')) cls = 'text-green-bright bg-green-soft/20 block';
          else if (line.startsWith('-') && !line.startsWith('---')) cls = 'text-danger bg-danger/10 block';
          else if (line.startsWith('@@')) cls = 'text-slate font-semibold block';
          return (
            <span key={i} className={cls}>
              {line}
              {'\n'}
            </span>
          );
        })}
      </pre>
    );
  };

  return (
    <div className="flex-1 flex h-full bg-ide overflow-hidden select-none font-sans">
      {/* Left Sidebar: Pull Request List */}
      <aside className="w-[272px] shrink-0 border-r border-line bg-raised flex flex-col h-full overflow-hidden">
        <div className="p-3.5 border-b border-line space-y-3">
          <div className="flex items-center justify-between gap-2 pl-8">
            <div className="flex items-center gap-1.5 text-xs font-mono font-semibold uppercase tracking-wider text-text whitespace-nowrap">
              <GitPullRequest className="w-3.5 h-3.5 text-green-bright shrink-0" />
              <span>Pull Requests</span>
            </div>
            <div className="flex items-center gap-1">
              {(['all', 'open', 'closed'] as const).map(st => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStateFilter(st)}
                  className={`px-2 py-0.5 rounded text-[10px] font-mono uppercase transition-colors ${
                    stateFilter === st
                      ? 'bg-green-soft text-green-bright border border-green/30 font-semibold'
                      : 'text-subtle hover:text-text'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {/* Direct PR # jump */}
          <form
            onSubmit={e => {
              e.preventDefault();
              const num = parseInt(customPrInput.trim(), 10);
              if (!Number.isNaN(num) && num > 0) {
                runReview(num, depth);
              }
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="number"
              min={1}
              value={customPrInput}
              onChange={e => setCustomPrInput(e.target.value)}
              placeholder="Jump to PR #..."
              className="flex-1 bg-surface border border-line rounded px-2.5 py-1 text-xs font-mono text-text placeholder-subtle focus:outline-none focus:ring-1 focus:ring-green-bright"
            />
            <Button type="submit" variant="secondary" size="sm" className="text-[11px] font-mono">
              Analyze
            </Button>
          </form>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-line">
          {loadingPulls ? (
            <div className="p-4 space-y-3">
              <Skeleton className="h-14 w-full rounded" />
              <Skeleton className="h-14 w-full rounded" />
              <Skeleton className="h-14 w-full rounded" />
            </div>
          ) : pullsError ? (
            <div className="p-4">
              <ErrorState title="PR Fetch Failed" whatHappened={pullsError} onRetry={() => setStateFilter(s => s)} />
            </div>
          ) : pulls.length === 0 ? (
            <div className="p-6 text-center text-xs text-subtle font-mono">
              No pull requests found for {repoId}. Enter any PR # above to inspect.
            </div>
          ) : (
            pulls.map(pr => {
              const isSelected = selectedPR === pr.number;
              return (
                <button
                  key={pr.number}
                  type="button"
                  onClick={() => runReview(pr.number, depth)}
                  className={`w-full text-left p-3.5 space-y-1.5 transition-colors cursor-pointer ${
                    isSelected ? 'bg-surface border-l-2 border-l-green-bright' : 'hover:bg-surface/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-green-bright font-semibold">
                      #{pr.number}
                    </span>
                    <Badge
                      variant={
                        pr.state === 'open' ? 'green' : pr.state === 'merged' ? 'neutral' : 'default'
                      }
                    >
                      {pr.state}
                    </Badge>
                  </div>
                  <div className="text-xs font-medium text-text line-clamp-2 leading-snug">
                    {pr.title}
                  </div>
                  <div className="flex items-center gap-2 text-[10px] font-mono text-subtle">
                    <span>@{pr.author}</span>
                    <span>•</span>
                    <span className="truncate">{pr.head_branch} → {pr.base_branch}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Workspace: AST Diff + Neo4j Impact + AI Findings */}
      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {loadingReview ? (
          <div className="p-8 space-y-4 max-w-5xl mx-auto w-full">
            <div className="flex items-center gap-2.5 text-xs font-mono text-muted">
              <Loader2 className="w-4 h-4 text-green-bright animate-spin" />
              <span>Parsing PR diff hunks, mapping AST symbols &amp; computing Neo4j blast radius...</span>
            </div>
            <Skeleton className="h-24 w-full rounded-lg" />
            <Skeleton className="h-64 w-full rounded-lg" />
          </div>
        ) : reviewError ? (
          <div className="p-8 max-w-2xl mx-auto w-full">
            <ErrorState
              title="PR Review Analysis Failed"
              whatHappened={reviewError}
              onRetry={() => selectedPR && runReview(selectedPR, depth)}
            />
          </div>
        ) : !review ? (
          <div className="flex-1 flex items-center justify-center p-8">
            <EmptyState
              title="Select a Pull Request to Review"
              description="DevGraph maps changed lines to Tree-sitter AST symbols, traverses Neo4j callers for blast radius, and synthesizes grounded review findings."
            />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-6 space-y-6 select-text">
            <div className="max-w-5xl mx-auto space-y-6">
              {/* PR Header */}
              <div className="rounded-xl border border-line bg-surface p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs text-green-bright font-bold">
                        PR #{review.pr.number}
                      </span>
                      <Badge variant={review.pr.state === 'open' ? 'green' : 'neutral'}>
                        {review.pr.state}
                      </Badge>
                      <RiskPill risk={review.risk_level} />
                      <span className="text-[11px] font-mono text-subtle">
                        +{review.pr.additions} / -{review.pr.deletions} across {review.pr.changed_files_count} files
                      </span>
                    </div>
                    <h1 className="text-lg font-semibold text-text tracking-tight">
                      {review.pr.title}
                    </h1>
                    <div className="flex items-center gap-2 text-xs font-mono text-subtle flex-wrap">
                      <span>@{review.pr.author}</span>
                      <span>•</span>
                      <span className="inline-flex items-center gap-1 text-muted">
                        <GitBranch className="w-3 h-3" />
                        {review.pr.head_branch} → {review.pr.base_branch}
                      </span>
                      {review.pr.html_url && (
                        <a
                          href={review.pr.html_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-green-bright hover:underline ml-1"
                        >
                          GitHub <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <select
                      value={depth}
                      onChange={e => {
                        const nextD = Number(e.target.value);
                        setDepth(nextD);
                        runReview(review.pr.number, nextD);
                      }}
                      className="bg-raised border border-line rounded px-2.5 py-1.5 text-xs font-mono text-text"
                      aria-label="Blast radius depth"
                    >
                      <option value={1}>1 Hop</option>
                      <option value={2}>2 Hops</option>
                      <option value={3}>3 Hops</option>
                    </select>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={handleAskAIAboutPR}
                      leftIcon={<Sparkles className="w-3.5 h-3.5 text-green-bright" />}
                    >
                      Ask AI
                    </Button>
                    <Button
                      variant="green"
                      size="sm"
                      onClick={() => runReview(review.pr.number, depth)}
                      leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                    >
                      Re-analyze
                    </Button>
                  </div>
                </div>

                {/* Metrics Strip */}
                <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 pt-2 border-t border-line font-mono text-xs">
                  <div className="p-2.5 rounded bg-raised border border-line min-w-0">
                    <div className="text-[10px] text-subtle uppercase truncate">Modified Symbols</div>
                    <div className="text-base font-bold text-text mt-0.5">
                      {review.modified_symbols.length}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-raised border border-line min-w-0">
                    <div className="text-[10px] text-subtle uppercase truncate">Direct Impact</div>
                    <div className="text-base font-bold text-terracotta mt-0.5">
                      {review.impact.direct_count}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-raised border border-line min-w-0">
                    <div className="text-[10px] text-subtle uppercase truncate">Transitive Impact</div>
                    <div className="text-base font-bold text-text mt-0.5">
                      {review.impact.transitive_count}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-raised border border-line min-w-0">
                    <div className="text-[10px] text-subtle uppercase truncate">Tests in PR</div>
                    <div className="mt-1 flex items-center gap-1.5">
                      {review.has_tests_in_pr ? (
                        <span className="text-green-bright font-semibold inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Included
                        </span>
                      ) : (
                        <span className="text-ember font-semibold inline-flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5" /> Missing
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* AI Summary */}
                <div className="p-3.5 rounded-lg bg-ide border border-line space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-mono text-green-bright font-semibold uppercase">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Architectural Review Summary</span>
                  </div>
                  <p className="text-xs text-muted leading-relaxed">{review.summary}</p>
                </div>
              </div>

              {/* Tabs */}
              <div className="flex items-center gap-2 border-b border-line pb-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('findings')}
                  className={`px-3 py-1.5 rounded text-xs font-mono transition-colors ${
                    activeTab === 'findings'
                      ? 'bg-green-soft text-green-bright border border-green/30 font-semibold'
                      : 'text-muted hover:text-text'
                  }`}
                >
                  AI Review Findings ({review.findings.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('files')}
                  className={`px-3 py-1.5 rounded text-xs font-mono transition-colors ${
                    activeTab === 'files'
                      ? 'bg-green-soft text-green-bright border border-green/30 font-semibold'
                      : 'text-muted hover:text-text'
                  }`}
                >
                  Changed Files &amp; AST Diff ({review.changed_files.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('impact')}
                  className={`px-3 py-1.5 rounded text-xs font-mono transition-colors ${
                    activeTab === 'impact'
                      ? 'bg-green-soft text-green-bright border border-green/30 font-semibold'
                      : 'text-muted hover:text-text'
                  }`}
                >
                  Blast Radius ({review.impact.total_impacted})
                </button>
              </div>

              {/* Tab 1: AI Review Findings */}
              {activeTab === 'findings' && (
                <div className="space-y-3">
                  {review.findings.map((f, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-line bg-surface p-4 space-y-2.5 hover:border-line-strong transition-colors"
                    >
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            {renderSeverityBadge(f.severity)}
                            <span className="font-semibold text-sm text-text">{f.title}</span>
                          </div>
                          <div className="text-[11px] font-mono text-subtle">
                            {f.file}:{f.line} {f.symbol ? `• ${f.symbol}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenInCode(f.file, f.line)}
                            className="px-2 py-1 rounded bg-raised border border-line text-[11px] font-mono text-muted hover:text-text inline-flex items-center gap-1"
                          >
                            <FileCode className="w-3 h-3" /> Code
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCheckImpact(f.symbol || f.file)}
                            className="px-2 py-1 rounded bg-raised border border-line text-[11px] font-mono text-muted hover:text-green-bright inline-flex items-center gap-1"
                          >
                            <ShieldAlert className="w-3 h-3" /> Impact
                          </button>
                          {f.symbol && (
                            <button
                              type="button"
                              onClick={() => handleTraceConnections(f.symbol)}
                              className="px-2 py-1 rounded bg-raised border border-line text-[11px] font-mono text-muted hover:text-text inline-flex items-center gap-1"
                            >
                              <Route className="w-3 h-3" /> Connections
                            </button>
                          )}
                        </div>
                      </div>

                      <p className="text-xs text-muted leading-relaxed">{f.description}</p>
                      <div className="p-2.5 rounded bg-ide border border-line text-xs font-mono text-green-bright">
                        Suggestion: {f.suggestion}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Tab 2: Changed Files & AST Symbols */}
              {activeTab === 'files' && (
                <div className="space-y-4">
                  {review.changed_files.map(cf => (
                    <div key={cf.filename} className="rounded-lg border border-line bg-surface p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 font-mono text-xs">
                          <FileCode className="w-4 h-4 text-green-bright" />
                          <span className="text-text font-semibold">{cf.filename}</span>
                          <Badge variant="default">{cf.status}</Badge>
                          <span className="text-green-bright">+{cf.additions}</span>
                          <span className="text-danger">-{cf.deletions}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenInCode(cf.filename, 1)}
                            className="px-2 py-1 rounded bg-raised border border-line text-[11px] font-mono text-muted hover:text-text"
                          >
                            Open File
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCheckImpact(cf.filename)}
                            className="px-2 py-1 rounded bg-raised border border-line text-[11px] font-mono text-muted hover:text-green-bright"
                          >
                            Check Blast Radius
                          </button>
                        </div>
                      </div>

                      {cf.modified_symbols.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {cf.modified_symbols.map(sym => (
                            <button
                              key={`${cf.filename}-${sym.name}-${sym.start_line}`}
                              type="button"
                              onClick={() => handleCheckImpact(sym.name)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-green-soft/40 border border-green/30 text-[11px] font-mono text-green-bright hover:bg-green-soft/60"
                            >
                              <Box className="w-3 h-3" />
                              {sym.name} (L{sym.start_line}-{sym.end_line})
                            </button>
                          ))}
                        </div>
                      )}

                      {renderPatchLines(cf.patch)}
                    </div>
                  ))}
                </div>
              )}

              {/* Tab 3: Blast Radius Impact */}
              {activeTab === 'impact' && (
                <div className="space-y-3">
                  {review.impact.impacted_nodes.length === 0 ? (
                    <div className="p-6 rounded-lg border border-line bg-surface text-center text-xs font-mono text-muted">
                      No upstream Neo4j dependents found. Ensure the repository is indexed in the Graph view for full cross-file blast-radius analysis.
                    </div>
                  ) : (
                    review.impact.impacted_nodes.map(node => (
                      <div
                        key={node.node_id}
                        className="rounded-lg border border-line bg-surface p-3.5 flex items-center justify-between gap-3 flex-wrap"
                      >
                        <div className="space-y-1 font-mono text-xs">
                          <div className="flex items-center gap-2">
                            <RiskPill risk={node.risk} />
                            <span className="text-text font-semibold">{node.node_id}</span>
                            <span className="text-[11px] text-subtle">
                              {node.direct ? 'Direct (Hop 1)' : `Transitive (Hop ${node.distance})`}
                            </span>
                          </div>
                          <div className="text-[11px] text-subtle">
                            Path: {node.path.join(' → ')}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleCheckImpact(node.node_id)}
                            className="px-2 py-1 rounded bg-raised border border-line text-[11px] font-mono text-muted hover:text-green-bright inline-flex items-center gap-1"
                          >
                            <ShieldAlert className="w-3 h-3" /> Impact
                          </button>
                          <button
                            type="button"
                            onClick={() => navigate(`/w/${encodeURIComponent(repoId)}/graph`)}
                            className="px-2 py-1 rounded bg-raised border border-line text-[11px] font-mono text-muted hover:text-text inline-flex items-center gap-1"
                          >
                            <Network className="w-3 h-3" /> Graph
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default PRReviewPage;
