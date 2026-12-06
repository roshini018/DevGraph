import React, { memo } from 'react';
import type { NodeProps } from '@xyflow/react';
import { FolderOpen, ChevronDown } from 'lucide-react';

export interface SwimlaneGroupData extends Record<string, unknown> {
  label: string;
  fileCount: number;
  connectionCount?: number;
  width: number;
  height: number;
  isCollapsed?: boolean;
  onToggleFolder?: (folderKey: string) => void;
}

const SwimlaneGroupNodeInner: React.FC<NodeProps> = ({ data }) => {
  const groupData = data as unknown as SwimlaneGroupData;

  return (
    <div
      style={{ width: `${groupData.width}px`, height: `${groupData.height}px` }}
      className="rounded-lg border border-line-strong bg-surface/65 select-none relative pointer-events-none transition-colors duration-150"
    >
      {/* Header strip */}
      <div className="h-10 px-3 flex items-center justify-between rounded-t-lg border-b border-line bg-raised/85">
        <div className="flex items-center gap-2 min-w-0 font-mono text-xs text-text font-semibold">
          <FolderOpen className="w-3.5 h-3.5 text-slate shrink-0" />
          <span className="truncate">{groupData.label}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0 pointer-events-auto">
          <span className="px-1.5 py-0.5 rounded bg-surface border border-line text-[10px] font-mono text-muted">
            {groupData.fileCount} {groupData.fileCount === 1 ? 'item' : 'items'}
          </span>

          {groupData.onToggleFolder && (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                groupData.onToggleFolder?.(groupData.label);
              }}
              className="nodrag nopan p-1 rounded border border-line bg-surface hover:bg-raised hover:border-line-strong text-muted hover:text-text transition-colors cursor-pointer"
              title={`Collapse folder ${groupData.label}`}
              aria-label={`Collapse folder ${groupData.label}`}
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export const SwimlaneGroupNode = memo(SwimlaneGroupNodeInner);
export default SwimlaneGroupNode;
