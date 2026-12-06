import { fetchPullResource, type DependencyPath, type ImpactSeed, type PullImpact, type PullRequest } from './pullRequests';

export const severities = ['critical', 'high', 'medium', 'low', 'informational'] as const;
export type Severity = typeof severities[number];

export const categories = {
  logic: 'Logic',
  breaking_api: 'Breaking API',
  cross_file: 'Cross-file compatibility',
  dependency: 'Dependency usage',
  exception_handling: 'Exception handling',
  security: 'Security',
  performance: 'Performance',
  edge_case: 'Edge case',
  tests: 'Tests',
  resource_management: 'Resource management',
};
export type Category = keyof typeof categories;
export type DiffSide = 'base' | 'head';
export type DiffLineLocation = { side: DiffSide; line: number };

export interface ReviewEvidence {
  id: string;
  path: string;
  revision: string;
  side: DiffSide;
  kind: 'diff' | 'affected' | 'test';
  start_line: number;
  end_line: number;
  snippet: string;
  changed_lines: number[];
  symbol: string | null;
  reference_line?: number | null;
  diff_path: string | null;
  page: number | null;
}

export interface ReviewPath {
  id: string;
  path: DependencyPath;
  affected_id: string;
  seed_name: string;
  seed_kind: string;
  seed_change: ImpactSeed['change'];
  seed_path: string;
  seed_page: number;
  source_ids: string[];
  anchor_ids: string[];
}

export interface ReviewFinding {
  id: string;
  title: string;
  severity: Severity;
  category: Category;
  file_path: string;
  start_line: number;
  end_line: number;
  revision: string;
  diff_side: DiffSide;
  affected_symbol: string | null;
  explanation: string;
  consequence: string;
  resolution: string;
  evidence_ids: string[];
  citations: { evidence_id: string; start_line: number; end_line: number; quote: string }[];
  path_ids: string[];
  verification: 'location_validated';
  assessment: 'potential_issue';
  diff_path: string;
  diff_page: number;
  diff_line: number;
}

export interface PullReviewResult {
  repo_id: string;
  number: number;
  base_sha: string;
  head_sha: string;
  merge_base_sha: string | null;
  graph: PullImpact['snapshot'];
  coverage: {
    changed_files: number;
    inspected_files: number;
    reviewed_files: string[];
    changed_symbols: number;
    affected_sources: number;
    test_sources: number;
    partial: boolean;
  };
  generated_at: string;
  provider: 'openai' | 'gemini';
  model: string;
  summary: string;
  findings: ReviewFinding[];
  evidence: ReviewEvidence[];
  paths: ReviewPath[];
  checks: {
    revision: string;
    checks: Record<string, number> | null;
    combined_status: 'success' | 'failure' | 'pending' | 'unknown' | null;
    statuses_count: number | null;
    limited: boolean;
  };
  limitations: string[];
  rejected_findings: number;
}

export function generatePullReview(root: string, pr: PullRequest, signal: AbortSignal) {
  return fetchPullResource<PullReviewResult>(`${root}/review`, signal, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base_sha: pr.base.sha, head_sha: pr.head.sha, allow_external_processing: true }),
  });
}

export function sourceUrl(repoId: string, revision: string, path: string, start: number, end: number) {
  const repo = repoId.split('/').map(encodeURIComponent).join('/');
  const file = path.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${repo}/blob/${encodeURIComponent(revision)}/${file}#L${start}-L${end}`;
}

export function filterFindings(findings: ReviewFinding[], severity: string, category: string, path: string, search: string) {
  const query = search.trim().toLowerCase();
  return findings.filter(finding =>
    (!severity || finding.severity === severity)
    && (!category || finding.category === category)
    && (!path || finding.file_path === path)
    && (!query || [finding.title, finding.file_path, finding.affected_symbol, finding.explanation]
      .some(field => field?.toLowerCase().includes(query))),
  );
}
