import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  X,
  FileCode2,
  Box,
  Braces,
  Workflow,
  Shapes,
  Package,
  Copy,
  Check,
  Sparkles,
  ArrowDownRight,
  ArrowUpRight,
  ShieldAlert,
  ArrowRightLeft,
  Code2,
  Crosshair,
} from 'lucide-react';
import type { SymbolKind } from '../../../types/api';
import { useAppStore } from '../../../store/useAppStore';
import { Button } from '../../../components/ui/Button';
import { Badge } from '../../../components/ui/Badge';
import { NODE_STYLE_META } from './graphTheme';

export interface SelectedGraphRelationship {
  nodeId: string;
  label: string;
  file: string;
  line?: number;
  kind: string;
  resolved?: boolean;
}

export interface SelectedGraphItem {
  id: string;
  name: string;
  path: string;
  type: SymbolKind | 'edge';
  startLine?: number;
  endLine?: number;
  language?: string;
  signature?: string;
  docstring?: string;
  summary?: string;
  sourceSnippet?: string;
  symbols?: Array<{ name: string; kind: string; line?: number }>;
  incoming: SelectedGraphRelationship[];
  outgoing: SelectedGraphRelationship[];
}

export interface GraphDetailsDrawerProps {
  item: SelectedGraphItem | null;
  isFocused?: boolean;
  onFocusNode?: (nodeId: string) => void;
  onExitFocus?: () => void;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
}

function getDrawerIcon(type: SelectedGraphItem['type']) {
  const cls = 'w-4 h-4 shrink-0';
  switch (type) {
    case 'class':
      return <Box className={`${cls} text-ember`} />;
    case 'function':
      return <Braces className={`${cls} text-green-bright`} />;
    case 'method':
      return <Workflow className={`${cls} text-sage`} />;
    case 'interface':
      return <Shapes className={`${cls} text-slate`} />;
    case 'import':
      return <Package className={`${cls} text-muted`} />;
    default:
      return <FileCode2 className={`${cls} text-slate`} />;
  }
}

export const GraphDetailsDrawer: React.FC<GraphDetailsDrawerProps> = ({
  item,
  isFocused = false,
  onFocusNode,
  onExitFocus,
  onClose,
  onSelectNode,
}) => {
  const navigate = useNavigate();
  const {
    openFile,
    setActiveFile,
    setImpactTargets,
    setMultiSelection,
    selectedRepo,
    setRightOpen,
  } = useAppStore();

  const repoId =
    selectedRepo?.full_name || selectedRepo?.id || selectedRepo?.repo_name || '';

  const [copied, setCopied] = useState(false);

  if (!item) return null;

  const isFileOrSymbol = item.type !== 'edge';
  const kindMeta =
    item.type !== 'edge'
      ? NODE_STYLE_META[item.type] || NODE_STYLE_META.file
      : null;

  const handleCopyPath = () => {
    navigator.clipboard.writeText(item.path);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleOpenCode = () => {
    if (!repoId || !item.path) return;
    openFile(item.path, item.startLine || 1, item.endLine || item.startLine || 1);
    navigate(`/w/${encodeURIComponent(repoId)}`);
  };

  const handleAskAI = () => {
    if (item.path) setActiveFile(item.path);
    setRightOpen(true);
  };

  const handleImpact = () => {
    if (!repoId) return;
    const targetSymbol = item.type === 'file'
      ? item.symbols?.[0]?.name || item.path || item.name
      : item.name || item.path;
    if (!targetSymbol) return;
    setImpactTargets([targetSymbol]);
    navigate(`/w/${encodeURIComponent(repoId)}/impact?target=${encodeURIComponent(targetSymbol)}`);
  };

  const handleCompare = () => {
    if (!repoId) return;
    const ref = item.type === 'file' ? item.path : item.name;
    setMultiSelection([ref]);
    navigate(`/w/${encodeURIComponent(repoId)}/connections?source=${encodeURIComponent(ref)}`);
  };

  const lineBadge =
    typeof item.startLine === 'number'
      ? item.endLine && item.endLine > item.startLine
        ? `L${item.startLine}–${item.endLine}`
        : `L${item.startLine}`
      : null;

  return (
    <aside
      aria-label="Node Details"
      className="w-[310px] h-full bg-surface border-l border-line flex flex-col shrink-0 select-none overflow-hidden font-sans z-20"
    >
      {/* Header */}
      <div className="h-10 px-3 border-b border-line flex items-center justify-between shrink-0 bg-surface">
        <div className="flex items-center gap-2 min-w-0">
          {getDrawerIcon(item.type)}
          <span
            className="font-mono font-semibold text-text text-xs truncate max-w-[165px]"
            title={item.name}
          >
            {item.name}
          </span>
          <Badge variant="neutral" className="text-[10px] py-0 px-1.5">
            {kindMeta ? kindMeta.label : 'Relation'}
          </Badge>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="text-subtle hover:text-text p-1 rounded transition-colors cursor-pointer"
          aria-label="Close details panel"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
        {/* Location & Metadata */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-mono uppercase text-subtle tracking-wider">
            <span>Location</span>
            <div className="flex items-center gap-1.5">
              {item.language && <span className="text-muted">{item.language}</span>}
              {lineBadge && <span className="text-text">{lineBadge}</span>}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-ide border border-line font-mono text-[11px] text-muted">
            <span className="truncate" title={item.path}>
              {item.path}
            </span>
            <button
              type="button"
              onClick={handleCopyPath}
              className="text-subtle hover:text-text p-0.5 rounded shrink-0 transition-colors cursor-pointer"
              title="Copy path"
              aria-label="Copy path"
            >
              {copied ? (
                <Check className="w-3 h-3 text-green-bright" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
          </div>
        </div>

        {/* Real Signature / Documentation / Summary if present */}
        {(item.signature || item.docstring || item.summary || item.sourceSnippet) && (
          <div className="space-y-1.5">
            <div className="text-[10px] font-mono uppercase text-subtle tracking-wider">
              Details
            </div>
            {item.signature && (
              <pre className="p-2 rounded bg-ide border border-line font-mono text-[11px] text-text overflow-x-auto whitespace-pre-wrap break-words">
                {item.signature}
              </pre>
            )}
            {(item.docstring || item.summary) && (
              <div className="p-2.5 rounded bg-raised/50 border border-line text-xs text-muted leading-relaxed">
                {item.docstring || item.summary}
              </div>
            )}
            {item.sourceSnippet && item.sourceSnippet !== item.signature && (
              <pre className="p-2 rounded bg-ide border border-line font-mono text-[11px] text-muted overflow-x-auto max-h-36">
                {item.sourceSnippet}
              </pre>
            )}
          </div>
        )}

        {/* Contained Symbols (for File nodes) */}
        {item.symbols && item.symbols.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-mono uppercase text-subtle tracking-wider">
              <span>Defined Symbols</span>
              <span>{item.symbols.length}</span>
            </div>
            <div className="space-y-1 max-h-36 overflow-y-auto font-mono text-[11px]">
              {item.symbols.map((sym, i) => (
                <div
                  key={`${sym.name}-${i}`}
                  className="px-2 py-1 rounded bg-raised/60 border border-line flex items-center justify-between gap-2 text-muted"
                >
                  <span className="truncate text-text">{sym.name}</span>
                  <div className="flex items-center gap-1.5 text-[10px] text-subtle shrink-0">
                    <span>{sym.kind}</span>
                    {typeof sym.line === 'number' && sym.line > 0 && <span>:{sym.line}</span>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Incoming Relationships */}
        <div className="space-y-1.5">
          <div className="text-[10px] font-mono uppercase text-subtle tracking-wider flex items-center gap-1.5">
            <ArrowDownRight className="w-3 h-3 text-green-bright" />
            <span>Incoming ({item.incoming.length})</span>
          </div>

          <div className="space-y-1 max-h-40 overflow-y-auto font-mono text-[11px]">
            {item.incoming.length === 0 ? (
              <div className="text-subtle text-[11px] px-1 py-0.5">
                No incoming dependencies
              </div>
            ) : (
              item.incoming.map((rel, i) => (
                <button
                  key={`${rel.nodeId}-${rel.kind}-${i}`}
                  type="button"
                  onClick={() => onSelectNode(rel.nodeId || rel.file)}
                  className={`w-full text-left px-2 py-1.5 rounded bg-raised/60 hover:bg-raised border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                    rel.resolved === false
                      ? 'border-dashed border-ember/50 text-muted'
                      : 'border-line text-muted hover:text-text'
                  }`}
                >
                  <div className="truncate">
                    <span className="text-text font-medium">{rel.label}</span>
                    <span className="text-subtle text-[10px] ml-1.5 uppercase">
                      {rel.kind}
                    </span>
                  </div>
                  <span className="text-[10px] text-subtle shrink-0">
                    {rel.file ? rel.file.split('/').pop() : ''}
                    {typeof rel.line === 'number' && rel.line > 0 ? `:${rel.line}` : ''}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Outgoing Relationships */}
        <div className="space-y-1.5">
          <div className="text-[10px] font-mono uppercase text-subtle tracking-wider flex items-center gap-1.5">
            <ArrowUpRight className="w-3 h-3 text-slate" />
            <span>Outgoing ({item.outgoing.length})</span>
          </div>

          <div className="space-y-1 max-h-40 overflow-y-auto font-mono text-[11px]">
            {item.outgoing.length === 0 ? (
              <div className="text-subtle text-[11px] px-1 py-0.5">
                No outgoing dependencies
              </div>
            ) : (
              item.outgoing.map((rel, i) => (
                <button
                  key={`${rel.nodeId}-${rel.kind}-${i}`}
                  type="button"
                  onClick={() => onSelectNode(rel.nodeId || rel.file)}
                  className={`w-full text-left px-2 py-1.5 rounded bg-raised/60 hover:bg-raised border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                    rel.resolved === false
                      ? 'border-dashed border-ember/50 text-muted'
                      : 'border-line text-muted hover:text-text'
                  }`}
                >
                  <div className="truncate">
                    <span className="text-text font-medium">{rel.label}</span>
                    <span className="text-subtle text-[10px] ml-1.5 uppercase">
                      {rel.kind}
                    </span>
                  </div>
                  <span className="text-[10px] text-subtle shrink-0">
                    {rel.file ? rel.file.split('/').pop() : ''}
                    {typeof rel.line === 'number' && rel.line > 0 ? `:${rel.line}` : ''}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Actions */}
        {isFileOrSymbol && (
          <div className="pt-2.5 border-t border-line space-y-1.5">
            {onFocusNode && (
              <Button
                variant={isFocused ? 'green' : 'secondary'}
                size="sm"
                onClick={() => (isFocused ? onExitFocus?.() : onFocusNode(item.id))}
                className="w-full text-xs"
                leftIcon={<Crosshair className="w-3.5 h-3.5" />}
              >
                {isFocused ? 'Exit focus mode' : 'Focus neighborhood'}
              </Button>
            )}

            {item.path && (
              <Button
                variant="white"
                size="sm"
                onClick={handleOpenCode}
                className="w-full text-xs"
                leftIcon={<Code2 className="w-3.5 h-3.5" />}
              >
                Open source
              </Button>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleImpact}
                className="text-[11px]"
                leftIcon={<ShieldAlert className="w-3 h-3 text-terracotta" />}
              >
                Impact
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleCompare}
                className="text-[11px]"
                leftIcon={<ArrowRightLeft className="w-3 h-3 text-slate" />}
              >
                Trace path
              </Button>
            </div>

            <Button
              variant="ghost"
              size="sm"
              onClick={handleAskAI}
              className="w-full text-xs"
              leftIcon={<Sparkles className="w-3.5 h-3.5 text-green-bright" />}
            >
              Ask AI about this {item.type}
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
};

export default GraphDetailsDrawer;
