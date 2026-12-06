import React, { memo } from 'react';
import { Handle, Position, useStore, type NodeProps, type ReactFlowState } from '@xyflow/react';
import {
  FileCode2,
  Box,
  Braces,
  Workflow,
  Shapes,
  Package,
  FolderClosed,
  Hash,
  ChevronRight,
} from 'lucide-react';
import type { SymbolKind } from '../../../types/api';
import { NODE_STYLE_META } from './graphTheme';

export interface FileCardData extends Record<string, unknown> {
  nodeId: string;
  fileName: string;
  folderPrefix?: string;
  fullPath: string;
  folderKey?: string;
  kind: SymbolKind;
  language?: string;
  inDegree: number;
  outDegree: number;
  connCount: number;
  symbolsCount?: number;
  startLine?: number;
  isCollapsedCluster?: boolean;
  collapsedFilesCount?: number;
  isSelected?: boolean;
  isFocusedTarget?: boolean;
  isNeighbor?: boolean;
  isDimmed?: boolean;
  isSearchMatch?: boolean;
  onToggleFolder?: (folderKey: string) => void;
}

type ZoomTier = 'far' | 'mid' | 'close';

const selectZoomTier = (state: ReactFlowState): ZoomTier => {
  const zoom = state.transform[2];
  if (zoom < 0.45) return 'far';
  if (zoom < 0.8) return 'mid';
  return 'close';
};

function renderNodeIcon(kind: SymbolKind, isCollapsed: boolean, className: string) {
  if (isCollapsed) return <FolderClosed className={className} />;
  switch (kind) {
    case 'class':
      return <Box className={className} />;
    case 'method':
      return <Workflow className={className} />;
    case 'interface':
      return <Shapes className={className} />;
    case 'import':
      return <Package className={className} />;
    case 'variable':
      return <Hash className={className} />;
    case 'function':
      return <Braces className={className} />;
    case 'file':
    case 'module':
    default:
      return <FileCode2 className={className} />;
  }
}

const FileCardNodeInner: React.FC<NodeProps> = ({ data, selected }) => {
  const card = data as unknown as FileCardData;
  const zoomTier = useStore(selectZoomTier);

  const isCollapsed = Boolean(card.isCollapsedCluster);
  const kind: SymbolKind = card.kind || 'file';
  const meta = isCollapsed
    ? NODE_STYLE_META.module_cluster
    : NODE_STYLE_META[kind] || NODE_STYLE_META.file;

  const isSelected = Boolean(selected || card.isSelected || card.isFocusedTarget);
  const isNeighbor = Boolean(card.isNeighbor && !isSelected);
  const isSearchMatch = Boolean(card.isSearchMatch && !isSelected);
  const isDimmed = Boolean(card.isDimmed && !isSelected && !isNeighbor && !isSearchMatch);

  const containerSurface = isSelected
    ? 'bg-surface border-green-bright ring-1 ring-green-bright/35'
    : isSearchMatch
    ? 'bg-surface border-ember ring-1 ring-ember/40'
    : isNeighbor
    ? 'bg-raised border-line-strong'
    : isCollapsed
    ? 'bg-surface border-dashed border-line-strong hover:border-slate'
    : 'bg-raised border-line hover:border-line-strong hover:bg-[#1B1B1B]';

  const dimensionsClass = isCollapsed
    ? 'w-[236px] min-h-[72px]'
    : 'w-[224px] min-h-[62px]';

  return (
    <div
      className={[
        'relative rounded-md border border-l-[3px] select-none font-sans transition-all duration-150',
        dimensionsClass,
        meta.accentBorderClass,
        containerSurface,
        isDimmed ? 'opacity-20' : 'opacity-100',
      ].join(' ')}
    >
      {/* Anchor Handles */}
      <Handle id="top-target" type="target" position={Position.Top} className="!w-1.5 !h-1.5 !opacity-0 !border-0" />
      <Handle id="top-source" type="source" position={Position.Top} className="!w-1.5 !h-1.5 !opacity-0 !border-0" />
      <Handle id="bottom-target" type="target" position={Position.Bottom} className="!w-1.5 !h-1.5 !opacity-0 !border-0" />
      <Handle id="bottom-source" type="source" position={Position.Bottom} className="!w-1.5 !h-1.5 !opacity-0 !border-0" />
      <Handle id="left-target" type="target" position={Position.Left} className="!w-1.5 !h-1.5 !opacity-0 !border-0" />
      <Handle id="left-source" type="source" position={Position.Left} className="!w-1.5 !h-1.5 !opacity-0 !border-0" />
      <Handle id="right-target" type="target" position={Position.Right} className="!w-1.5 !h-1.5 !opacity-0 !border-0" />
      <Handle id="right-source" type="source" position={Position.Right} className="!w-1.5 !h-1.5 !opacity-0 !border-0" />

      <div className="px-3 py-2.5 flex flex-col justify-between gap-1.5">
        {/* Top Row: Icon + Primary Name + Degree / Expand */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="shrink-0 flex items-center justify-center">
              {renderNodeIcon(
                kind,
                isCollapsed,
                `w-4 h-4 ${isSelected ? 'text-green-bright' : meta.iconColorClass}`
              )}
            </span>

            <div className="min-w-0">
              {zoomTier === 'close' && card.folderPrefix && !isCollapsed && (
                <div className="text-[10px] font-mono text-subtle truncate leading-none mb-1">
                  {card.folderPrefix}
                </div>
              )}
              <div
                className={[
                  'font-mono font-semibold truncate leading-tight',
                  zoomTier === 'far' ? 'text-[14px]' : 'text-[12.5px]',
                  isSelected ? 'text-text' : 'text-text',
                ].join(' ')}
                title={card.fullPath || card.fileName}
              >
                {card.fileName}
              </div>
            </div>
          </div>

          {isCollapsed && card.onToggleFolder && card.folderKey ? (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                card.onToggleFolder?.(card.folderKey!);
              }}
              className="nodrag nopan shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-raised border border-line hover:border-line-strong text-[10px] font-mono text-muted hover:text-text transition-colors"
              title="Expand folder"
            >
              <span>{card.collapsedFilesCount ?? 0}</span>
              <ChevronRight className="w-3 h-3" />
            </button>
          ) : (
            zoomTier !== 'far' && card.connCount > 0 && (
              <span
                className={[
                  'shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border leading-none',
                  isSelected
                    ? 'bg-green-soft text-green-bright border-green/40'
                    : 'bg-surface text-muted border-line',
                ].join(' ')}
                title={`${card.inDegree} incoming · ${card.outDegree} outgoing`}
              >
                {card.connCount}
              </span>
            )
          )}
        </div>

        {/* Bottom Metadata Row (hidden when zoomed far out for clarity) */}
        {zoomTier !== 'far' && (
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`px-1.5 py-[1px] rounded border text-[9px] tracking-wider uppercase ${meta.badgeClass}`}
              >
                {isCollapsed ? 'FOLDER' : meta.shortLabel}
              </span>

              {zoomTier === 'close' && !isCollapsed && typeof card.startLine === 'number' && (
                <span className="text-subtle">L{card.startLine}</span>
              )}

              {zoomTier === 'close' && !isCollapsed && kind === 'file' && (card.symbolsCount ?? 0) > 0 && (
                <span className="text-subtle truncate">{card.symbolsCount} sym</span>
              )}
            </div>

            {zoomTier === 'close' && (card.inDegree > 0 || card.outDegree > 0) && (
              <span className="text-subtle shrink-0">
                ↓{card.inDegree} ↑{card.outDegree}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export const FileCardNode = memo(FileCardNodeInner);
export default FileCardNode;
