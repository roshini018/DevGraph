import { useEffect, useRef } from 'react';
import type { DiffLineLocation } from '../../../api/pullReview';
import { Highlight, themes } from 'prism-react-renderer';
import type { ChangedFile, DiffLine } from '../../../api/pullRequests';

const syntax: Record<string, string> = {
  py: 'python', pyi: 'python', pyw: 'python', js: 'javascript', mjs: 'javascript',
  cjs: 'javascript', jsx: 'jsx', ts: 'typescript', mts: 'typescript', cts: 'typescript',
  tsx: 'tsx', json: 'json', css: 'css', html: 'markup', md: 'markdown',
  yaml: 'yaml', yml: 'yaml', sh: 'bash', go: 'go', rs: 'rust', java: 'java',
};

export function DiffStats({ additions, deletions }: { additions: number; deletions: number }) {
  return <span className="inline-flex gap-2 whitespace-nowrap font-mono text-xs">
    <span className="text-green-bright" aria-label={`${additions} additions`}>+{additions}</span>
    <span className="text-[#F78C93]" aria-label={`${deletions} deletions`}>−{deletions}</span>
  </span>;
}

function DiffRow({ line, code, focused }: { line: DiffLine; code: React.ReactNode; focused: boolean }) {
  const added = line.kind === 'addition';
  const removed = line.kind === 'deletion';
  return (
    <div data-review-line={focused || undefined} tabIndex={focused ? -1 : undefined}
      className={`grid ${focused ? 'ring-1 ring-inset ring-ember' : ''} grid-cols-[3.75rem_3.75rem_1.75rem_1fr] leading-5 ${added ? 'bg-green/15' : removed ? 'bg-danger/15' : ''}`}>
      <span className="border-r border-line/60 pr-2 text-right text-muted select-none" aria-label={line.old_line === null ? undefined : `Old line ${line.old_line}`}>{line.old_line}</span>
      <span className="border-r border-line/60 pr-2 text-right text-muted select-none" aria-label={line.new_line === null ? undefined : `New line ${line.new_line}`}>{line.new_line}</span>
      <span className={`text-center select-none ${added ? 'text-green-bright' : 'text-[#F78C93]'}`}>{added ? '+' : removed ? '−' : ''}</span>
      <code className="whitespace-pre pr-4">{code}</code>
    </div>
  );
}

const patchMessages = {
  unavailable: 'GitHub did not supply a text patch. This can happen for binary files, pure renames, or large diffs.',
  truncated: 'GitHub supplied an incomplete patch. Only the available lines are shown.',
  too_large: 'This patch exceeds DevGraph’s display limit. View the full change on GitHub.',
};

export function PullDiff({ file, location }: { file: ChangedFile; location?: DiffLineLocation }) {
  const diff = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!location) return;
    const row = diff.current?.querySelector<HTMLElement>('[data-review-line="true"]');
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
  }, [file, location]);
  return (
    <section ref={diff} aria-label={`Diff for ${file.path}`} className="min-w-0">
      {file.patch_status !== 'available' && (
        <p role="status" className="border-b border-line px-4 py-3 text-xs text-muted">{patchMessages[file.patch_status]}</p>
      )}
      <div className="overflow-x-auto bg-ide font-mono text-xs [tab-size:4]" tabIndex={0}>
        {file.hunks.map((hunk, index) => (
          <div key={index} className="w-max min-w-full">
            <div className="border-y border-line bg-raised px-3 py-2 text-muted">{hunk.header}</div>
            <Highlight theme={themes.vsDark} language={syntax[file.path.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'text'}
              code={hunk.lines.map((line) => line.kind === 'note' ? '' : line.text).join('\n')}>
              {({ tokens, getTokenProps }) => hunk.lines.map((line, row) => (
                <DiffRow key={row} line={line}
                  focused={location !== undefined && location.line === (location.side === 'base' ? line.old_line : line.new_line)} code={
                  line.kind === 'note' || !tokens[row] ? line.text
                    : tokens[row].map((token, col) => <span key={col} {...getTokenProps({ token })} />)
                } />
              ))}
            </Highlight>
          </div>
        ))}
      </div>
    </section>
  );
}
