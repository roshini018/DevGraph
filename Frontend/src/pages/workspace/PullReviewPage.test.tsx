import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PullListContent } from './PullReviewPage';
import type { PullPage } from '../../api/pullRequests';
import type { ReviewState } from './pulls/usePullResource';

const render = (state: ReviewState<PullPage>) => renderToStaticMarkup(
  <PullListContent state={state} retry={vi.fn()} select={vi.fn()} selected={null} />,
);

describe('pull request list states', () => {
  it('renders a loading skeleton with an accessible label', () => {
    const html = render({ status: 'loading' });
    expect(html).toContain('role="status"');
    expect(html).toContain('Loading pull requests');
    expect(html).toContain('animate-pulse');
    expect(html).not.toContain('No pull requests');
  });

  it('renders an empty state for an empty GitHub page', () => {
    const html = render({ status: 'ready', data: { items: [], page: 1, has_next: false, limited: false } });
    expect(html).toContain('No pull requests on this page.');
    expect(html).not.toContain('Loading pull requests');
  });

  it('shows a GitHub error and a retry button', () => {
    const html = render({ status: 'error', message: 'GitHub rate limit reached.' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('GitHub rate limit reached.');
    expect(html).toContain('Try again');
    expect(html).not.toContain('No pull requests');
  });

  it('offers GitHub connection for an expired session instead of retrying the same request', () => {
    const html = render({ status: 'error', httpStatus: 401, message: 'The GitHub session expired.' });
    expect(html).toContain('href="/connect"');
    expect(html).toContain('Connect to GitHub');
    expect(html).not.toContain('Try again');
  });
});
