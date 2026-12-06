import { useEffect, useState } from 'react';
import { fetchPullResource, PullRequestError } from '../../../api/pullRequests';

export type ReviewState<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string; httpStatus?: number }
  | { status: 'ready'; data: T };

export function usePullResource<T>(url: string | null) {
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([url, attempt]);
  const [result, setResult] = useState<{ key: string; state: ReviewState<T> }>();

  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    void fetchPullResource<T>(url, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ key, state: { status: 'ready', data } });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({
          key, state: { status: 'error', message: error instanceof Error ? error.message : 'Request failed.',
            httpStatus: error instanceof PullRequestError ? error.status : undefined },
        });
      },
    );
    return () => controller.abort();
  }, [key, url]);

  const state: ReviewState<T> = result?.key === key ? result.state : { status: 'loading' };
  return { state, retry: () => setAttempt((value) => value + 1) };
}
