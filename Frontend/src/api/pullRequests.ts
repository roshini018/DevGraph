export type PullStatus = 'open' | 'closed' | 'merged';
export type PullFilter = PullStatus | 'all';

interface Revision {
  ref: string;
  sha: string;
}

export interface PullRequest {
  number: number;
  title: string;
  description: string | null;
  author: string | null;
  created_at: string;
  updated_at: string;
  status: PullStatus;
  merged_at: string | null;
  base: Revision;
  head: Revision;
  changed_files: number;
  additions: number;
  deletions: number;
  url: string;
}

export interface PullPage {
  items: PullRequest[];
  page: number;
  has_next: boolean;
  limited: boolean;
}

export interface DiffLine {
  kind: 'context' | 'addition' | 'deletion' | 'note';
  text: string;
  old_line: number | null;
  new_line: number | null;
}

interface LineRange {
  start: number;
  count: number;
}

export interface ChangedFile {
  path: string;
  previous_path: string | null;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'unsupported';
  github_status: string;
  additions: number;
  deletions: number;
  patch_status: 'available' | 'unavailable' | 'truncated' | 'too_large';
  hunks: { header: string; old: LineRange; new: LineRange; lines: DiffLine[] }[];
}

export interface FilePage {
  items: ChangedFile[];
  page: number;
  has_next: boolean;
  limited: boolean;
  base_sha: string;
  head_sha: string;
}

interface SymbolLocation {
  path: string;
  name: string;
  kind: string;
  parent: string | null;
  signature: string | null;
  start_line: number;
  end_line: number;
  commit: string;
}

export interface FileAnalysis {
  path: string;
  status: 'complete' | 'partial' | 'skipped';
  message: string | null;
  diff_base_sha: string | null;
  head_sha: string;
  symbols: {
    status: 'added' | 'modified' | 'deleted' | 'renamed';
    old: SymbolLocation | null;
    new: SymbolLocation | null;
    graph_id: string | null;
  }[];
  graph: {
    status: 'unavailable' | 'not_indexed' | 'unknown_revision' | 'incompatible' | 'matched_revision';
    branch: string | null;
    commit: string | null;
    file_id: string | null;
    indexed_side: 'old' | 'new' | null;
  };
}

export function pullRequestsUrl(repoId: string, number?: number) {
  const base = `/api/repos/${encodeURIComponent(repoId)}/pulls`;
  return number === undefined ? base : `${base}/${number}`;
}

export function revisionParams(pr: PullRequest, page: number) {
  return new URLSearchParams({
    base_sha: pr.base.sha,
    head_sha: pr.head.sha,
    page: String(page),
  });
}

export class PullRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function fetchPullResource<T>(url: string, signal: AbortSignal, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, signal, credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new PullRequestError(response.status, typeof data?.detail === 'string'
      ? data.detail
      : `Could not load GitHub pull request data (HTTP ${response.status}).`);
  }
  return response.json() as Promise<T>;
}

export interface ImpactNode {
  id: string;
  name: string;
  kind: string;
  path: string;
}

export interface ImpactSeed {
  id: string;
  name: string;
  kind: string;
  path: string;
  page: number;
  change: 'added' | 'modified' | 'deleted' | 'renamed';
  mapping: 'verified' | 'candidate' | 'unmapped' | 'new';
  graph_id: string | null;
  symbol: FileAnalysis['symbols'][number] | null;
}

export interface DependencyEdge {
  dependent: ImpactNode;
  target: string;
  relationship: 'CALLS' | 'INHERITS' | 'IMPORTS';
  line: number | null;
}

export interface DependencyPath {
  seed_id: string;
  distance: number;
  edges: DependencyEdge[];
}

export interface PullImpact {
  repo_id: string;
  number: number;
  base_sha: string;
  head_sha: string;
  merge_base_sha: string | null;
  depth: number;
  snapshot: {
    status: 'verified' | 'legacy' | 'incompatible' | 'not_indexed' | 'unavailable';
    branch: string | null;
    commit: string | null;
    reference: 'merge_base' | 'base' | 'head' | null;
    partial: boolean | null;
  };
  summary: {
    changed_files: number;
    inspected_files: number;
    analyzed_files: number;
    changed_symbols: number;
    unmapped_symbols: number;
    direct_symbols: number | null;
    indirect_symbols: number | null;
    affected_files: number | null;
  };
  files: {
    path: string;
    previous_path: string | null;
    change: string;
    page: number;
    analysis: 'complete' | 'partial' | 'skipped';
    reason: string | null;
    unsupported: boolean;
  }[];
  seeds: ImpactSeed[];
  affected: { node: ImpactNode; distance: number; paths: DependencyPath[] }[];
  affected_files: string[];
  limitations: string[];
}

export function seedNodeId(seed: ImpactSeed): string {
  return seed.mapping === 'verified' && seed.graph_id ? seed.graph_id : `seed:${seed.id}`;
}
