import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { filterFindings, generatePullReview, sourceUrl, type PullReviewResult } from '../../../api/pullReview';
import type { ChangedFile, PullRequest } from '../../../api/pullRequests';
import { PullAIReviewPanel, ReviewFindingCard, ReviewResults } from './PullAIReviewPanel';
import { ReviewDependencyPath } from './PullImpactPanel';
import { PullDiff } from './PullDiff';
import { ReviewError, ReviewLoading } from './PullRequestStates';

const pr: PullRequest = {
  number: 1, title: 'Tax change', description: null, author: 'author', created_at: '2026-12-01',
  updated_at: '2026-12-01', status: 'open', merged_at: null, base: { ref: 'main', sha: 'a'.repeat(40) },
  head: { ref: 'feature', sha: 'b'.repeat(40) }, changed_files: 1, additions: 1, deletions: 1,
  url: 'https://github.com/owner/project/pull/1',
};

const finding: PullReviewResult['findings'][number] = {
  id: 'finding', title: 'Existing caller omits the tax argument', severity: 'high', category: 'cross_file',
  file_path: 'src/functions.py', start_line: 1, end_line: 1, revision: pr.head.sha, diff_side: 'head',
  affected_symbol: 'calculate', explanation: 'The call still passes one argument.',
  consequence: 'The call may raise TypeError.', resolution: 'Pass the tax argument.',
  evidence_ids: ['E001'], citations: [{ evidence_id: 'E001', start_line: 1, end_line: 1, quote: 'def calculate(value, tax):' }],
  path_ids: ['P001'], verification: 'location_validated', assessment: 'potential_issue',
  diff_path: 'src/functions.py', diff_page: 1, diff_line: 1,
};

const result: PullReviewResult = {
  repo_id: 'owner/project', number: pr.number, base_sha: pr.base.sha, head_sha: pr.head.sha,
  merge_base_sha: 'c'.repeat(40), generated_at: '2026-12-01T00:00:00Z', provider: 'gemini', model: 'fixture',
  graph: { status: 'verified', reference: 'merge_base', commit: 'c'.repeat(40), branch: 'main', partial: true },
  coverage: { changed_files: 1, inspected_files: 1, reviewed_files: ['src/functions.py'],
    affected_sources: 1, test_sources: 0, changed_symbols: 1, partial: true },
  summary: 'A tax argument is now required.', findings: [finding], rejected_findings: 0,
  evidence: [{ id: 'E001', kind: 'diff', symbol: 'calculate', path: 'src/functions.py', revision: pr.head.sha,
    side: 'head', start_line: 1, end_line: 1, snippet: 'def calculate(value, tax):',
    changed_lines: [1], diff_path: 'src/functions.py', page: 1 }],
  paths: [{ id: 'P001', affected_id: 'caller', seed_name: 'calculate', seed_kind: 'function',
    seed_change: 'modified', seed_path: 'src/functions.py', seed_page: 1, source_ids: ['E002'], anchor_ids: ['E001'],
    path: { seed_id: 'root', distance: 1, edges: [
      { dependent: { id: 'caller', name: 'service', kind: 'function', path: 'src/service.py' },
        target: 'callee', relationship: 'CALLS', line: 7 },
    ] } }],
  checks: { revision: pr.head.sha, checks: {}, combined_status: 'pending', statuses_count: 0, limited: false },
  limitations: ['CI is contextual.'],
};

afterEach(() => vi.unstubAllGlobals());

describe('PR AI Review', () => {
  it('sends consent and exact revision on generation', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(result)));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await expect(generatePullReview('/api/repos/owner%2Fproject/pulls/1', pr, signal)).resolves.toEqual(result);
    expect(fetch).toHaveBeenCalledWith('/api/repos/owner%2Fproject/pulls/1/review', expect.objectContaining({
      method: 'POST', signal, credentials: 'same-origin', cache: 'no-store',
      body: JSON.stringify({ base_sha: pr.base.sha, head_sha: pr.head.sha, allow_external_processing: true }),
    }));
  });

  it('surfaces generation errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ detail: 'The model provider rate limit was reached.' }), { status: 429 },
    )));
    await expect(generatePullReview('/pulls/1', pr, new AbortController().signal)).rejects
      .toThrow('The model provider rate limit was reached.');
    expect(renderToStaticMarkup(<ReviewError retry={vi.fn()} message="Provider rate limited." />)).toContain('role="alert"');
    expect(renderToStaticMarkup(<ReviewLoading label="Collecting evidence" />)).toContain('aria-label="Collecting evidence"');
  });

  it('shows external processing disclosure before generation', () => {
    const html = renderToStaticMarkup(<PullAIReviewPanel root="/pulls/1" pr={pr} openDiff={vi.fn()} openPath={vi.fn()} />);
    expect(html).toContain('configured external model provider');
    expect(html).toContain('Generate Review');
  });

  it('filters by severity, category, file and search together', () => {
    expect(filterFindings([finding], 'high', 'cross_file', 'src/functions.py', 'TAX')).toEqual([finding]);
    expect(filterFindings([finding], 'low', '', '', '')).toEqual([]);
    expect(filterFindings([finding], '', 'logic', '', '')).toEqual([]);
    expect(filterFindings([finding], '', '', 'other.py', '')).toEqual([]);
  });

  it('renders expandable evidence, a commit-pinned source link and navigation controls', () => {
    const html = renderToStaticMarkup(<ReviewFindingCard result={result} finding={finding} openDiff={vi.fn()} openPath={vi.fn()} />);
    expect(html.match(/<details/g)).toHaveLength(2);
    expect(html).toContain('def calculate(value, tax):');
    expect(html).toContain('Evidence location validated');
    expect(html).toContain('Open diff at line 1');
    expect(html).toContain('View dependency path');
    expect(html).toContain(sourceUrl(result.repo_id, pr.head.sha, finding.file_path, 1, 1));
  });

  it('focuses only the requested side of the changed diff', () => {
    const file: ChangedFile = {
      path: 'src/functions.py', previous_path: null, status: 'modified', github_status: 'modified',
      additions: 1, deletions: 1, patch_status: 'available',
      hunks: [{ header: '@@ -1 +1 @@', old: { start: 1, count: 1 }, new: { start: 1, count: 1 },
        lines: [{ kind: 'deletion', text: 'old', old_line: 1, new_line: null },
          { kind: 'addition', text: 'new', old_line: null, new_line: 1 }] }],
    };
    const html = renderToStaticMarkup(<PullDiff file={file} location={{ side: 'head', line: 1 }} />);
    expect(html.match(/data-review-line="true"/g)).toHaveLength(1);
    expect(html).toMatch(/data-review-line="true".*New line 1/);
  });

  it('reuses the impact path viewer and offers the changed-file diff', () => {
    const html = renderToStaticMarkup(<ReviewDependencyPath evidence={result.paths[0]} openDiff={vi.fn()} dismiss={vi.fn()} />);
    expect(html).toContain('Dependency path from AI Review');
    expect(html).toContain('calls');
    expect(html).toContain('src/service.py:7');
    expect(html).toContain('Open changed-file diff');
  });

  it('renders partial coverage and a truthful empty review', () => {
    const html = renderToStaticMarkup(<ReviewResults result={{ ...result, findings: [] }} openDiff={vi.fn()} openPath={vi.fn()} />);
    expect(html).toContain('Partial coverage');
    expect(html).toContain('No actionable findings were identified in the reviewed evidence.');
  });
});
