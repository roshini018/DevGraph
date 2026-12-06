import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PullImpact } from '../../../api/pullRequests';
import { PullImpactContent } from './PullImpactPanel';
import type { ReviewState } from './usePullResource';

function render(state: ReviewState<PullImpact>) {
  return renderToStaticMarkup(<PullImpactContent state={state} retry={vi.fn()} openDiff={vi.fn()} />);
}

const empty: PullImpact = {
  repo_id: 'owner/project', number: 1, base_sha: 'a', head_sha: 'b', merge_base_sha: 'c', depth: 2,
  snapshot: { status: 'legacy', branch: 'main', commit: null, reference: null, partial: null },
  summary: { changed_files: 1, inspected_files: 1, analyzed_files: 0, changed_symbols: 0,
    unmapped_symbols: 0, direct_symbols: null, indirect_symbols: null, affected_files: null },
  files: [], seeds: [], affected: [], affected_files: [], limitations: ['Patch unavailable.'],
};

describe('PR impact panel', () => {
  it('shows an accessible loading skeleton', () => {
    expect(render({ status: 'loading' })).toContain('aria-label="Analyzing pull request impact"');
  });

  it('explains stale revisions and offers retry', () => {
    const html = render({ status: 'error', message: 'The pull request changed during impact analysis.' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Try again');
  });

  it('does not render unverified impact counts as zero', () => {
    const html = render({ status: 'ready', data: empty });
    expect(html).toContain('Legacy graph');
    expect(html.match(/aria-label="Unavailable"/g)).toHaveLength(3);
    expect(html).toContain('No changed symbols or removed modules');
    expect(html).toContain('Patch unavailable.');
  });

  it('distinguishes a verified empty result from an unavailable one', () => {
    const html = render({ status: 'ready', data: {
      ...empty,
      snapshot: { ...empty.snapshot, status: 'verified', commit: 'c' },
      summary: { ...empty.summary, direct_symbols: 0, indirect_symbols: 0, affected_files: 0 },
    } });
    expect(html).toContain('Verified merge-base graph');
    expect(html).toContain('No dependent files reached within the analyzed graph');
    expect(html).not.toContain('aria-label="Unavailable"');
  });
});
