import { GitPullRequest } from 'lucide-react';

export function ReviewLoading({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3 p-5">
      <span className="sr-only">{label}</span>
      {[0, 1, 2, 3].map((row) => (
        <div aria-hidden="true" key={row} className="h-10 animate-pulse rounded border border-line bg-raised" />
      ))}
    </div>
  );
}

export function ReviewError({ message, retry, status, refresh }: {
  message: string; retry: () => void; status?: number; refresh?: () => void;
}) {
  return (
    <div role="alert" className="m-4 rounded border border-danger/30 bg-danger/5 p-4 text-sm">
      <p className="text-[#F78C93]">{message}</p>
      {status === 401 ? (
        <a href="/connect" className="mt-3 inline-block underline underline-offset-4">Connect to GitHub</a>
      ) : (
        <button type="button" className="mt-3 underline underline-offset-4" onClick={status === 409 && refresh ? refresh : retry}>
          {status === 409 && refresh ? 'Refresh pull request' : 'Try again'}
        </button>
      )}
    </div>
  );
}

export function ReviewEmpty({ message }: { message: string }) {
  return (
    <div role="status" className="flex items-center gap-2 p-5 text-sm text-muted">
      <GitPullRequest size={16} aria-hidden="true" /> {message}
    </div>
  );
}
