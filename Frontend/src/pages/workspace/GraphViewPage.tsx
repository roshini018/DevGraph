import React, { lazy, Suspense, useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ReactFlow,
  Background,
  MiniMap,
  Panel,
  useNodesState,
  useEdgesState,
  useReactFlow,
  ReactFlowProvider,
  type Node,
  type Edge,
  type OnNodeDrag,
  type OnSelectionChangeParams,
  BackgroundVariant,
} from '@xyflow/react';
import {
  Network,
  Layers,
  GitBranch,
  SlidersHorizontal,
  AlertTriangle,
  ArrowRightLeft,
  ShieldAlert,
  X,
  Crosshair,
  RotateCcw,
  Loader2,
  ZoomIn,
  ZoomOut,
  Maximize2,
  ChevronDown,
  ChevronUp,
  ArrowRight,
  Workflow,
  Search,
} from 'lucide-react';
import { getGraph, getNodeDetail, getRepoStats, indexRepository, USE_MOCKS } from '../../api/client';
import type { EdgeKind, RepoStats, GraphData, SymbolKind } from '../../types/api';
import { useAppStore } from '../../store/useAppStore';
import { Button } from '../../components/ui/Button';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';

import { FileCardNode } from './graph/FileCardNode';
import { SwimlaneGroupNode } from './graph/SwimlaneGroupNode';
import { LabeledEdge } from './graph/LabeledEdge';
import { GraphControlsSidebar } from './graph/GraphControlsSidebar';
import {
  GraphDetailsDrawer,
  type SelectedGraphItem,
  type SelectedGraphRelationship,
} from './graph/GraphDetailsDrawer';
import {
  buildFilteredGraph,
  computeFocusNeighborhood,
  createDefaultGraphFilters,
  type FocusDirection,
  type GraphFilterState,
  type GraphLayoutMode,
  type GraphViewMode,
  type LogicalNode,
} from './graph/graphFilters';
import { computeGraphLayout } from './graph/graphLayout';
import {
  ALL_NODE_KINDS,
} from './graph/graphFilters';
import {
  CANVAS_PALETTE,
  NODE_STYLE_META,
  RELATIONSHIP_STYLE_META,
  UNRESOLVED_EDGE_STYLE,
} from './graph/graphTheme';

const ArchitectureView = lazy(() => import('./graph/ArchitectureView').then(module => ({ default: module.ArchitectureView })));

const nodeTypes = {
  fileCard: FileCardNode,
  swimlaneGroup: SwimlaneGroupNode,
};

const edgeTypes = {
  labeled: LabeledEdge,
};

interface HoveredNodeInfo {
  id: string;
  label: string;
  kind: SymbolKind;
  filePath: string;
  startLine?: number;
  inDegree: number;
  outDegree: number;
  signature?: string;
  docstring?: string;
  isCollapsedCluster?: boolean;
  collapsedFilesCount?: number;
  x: number;
  y: number;
}

interface HoveredEdgeInfo {
  edgeId: string;
  sourceName: string;
  targetName: string;
  primaryKind: string;
  summary: string;
  resolved: boolean;
  line: number;
  x: number;
  y: number;
}

interface FetchState {
  key: string;
  graph: GraphData;
  stats: RepoStats | null;
  error: string | null;
}

function extractErrMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'error' in err) {
    const nested = (err as { error?: { message?: string } }).error?.message;
    if (nested) return nested;
  }
  return fallback;
}

function clampTooltipPos(x: number, y: number): { left: number; top: number } {
  if (typeof window === 'undefined') return { left: x, top: y };
  const left = Math.max(150, Math.min(window.innerWidth - 150, x));
  const top = Math.max(110, y - 12);
  return { left, top };
}

// ─── Canvas Zoom & Reset Controls + Dark MiniMap ─────────────────────────────

function GraphCanvasControls({
  onResetLayout,
}: {
  onResetLayout: () => void;
}) {
  const { zoomIn, zoomOut, fitView } = useReactFlow();

  return (
    <Panel position="bottom-right" className="!m-4 flex flex-col items-end gap-2">
      <div className="rounded-md border border-line bg-surface overflow-hidden shadow-lg">
        <MiniMap
          style={{
            position: 'relative',
            margin: 0,
            width: 148,
            height: 92,
            backgroundColor: CANVAS_PALETTE.surface,
          }}
          pannable
          zoomable
          nodeColor={n => {
            if (n.type === 'swimlaneGroup') return CANVAS_PALETTE.raised;
            const kind = (n.data?.kind as SymbolKind) || 'file';
            if (n.data?.isSelected || n.data?.isFocusedTarget) return '#00EA64';
            return NODE_STYLE_META[kind]?.minimapHex || '#7FA3BD';
          }}
          maskColor={CANVAS_PALETTE.minimapMask}
          className="!bg-surface !border-0"
        />
      </div>

      <div className="flex items-center rounded-md border border-line bg-surface shadow-lg divide-x divide-line overflow-hidden">
        <button
          type="button"
          onClick={() => zoomOut({ duration: 200 })}
          title="Zoom out"
          aria-label="Zoom out"
          className="w-8 h-7 flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => zoomIn({ duration: 200 })}
          title="Zoom in"
          aria-label="Zoom in"
          className="w-8 h-7 flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => fitView({ padding: 0.14, duration: 300 })}
          title="Fit graph to screen"
          aria-label="Fit graph to screen"
          className="px-2 h-7 flex items-center gap-1 text-[11px] font-mono text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
        >
          <Maximize2 className="w-3 h-3" />
          <span>Fit</span>
        </button>
        <button
          type="button"
          onClick={onResetLayout}
          title="Reset node positions and refit"
          aria-label="Reset layout"
          className="px-2 h-7 flex items-center gap-1 text-[11px] font-mono text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Reset</span>
        </button>
      </div>
    </Panel>
  );
}

// ─── Collapsible Legend ──────────────────────────────────────────────────────

function CollapsibleLegend({
  availableEdgeKinds,
}: {
  availableEdgeKinds: Array<{ kind: string; count: number }>;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Panel position="bottom-left" className="!m-4">
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-line bg-surface hover:bg-raised hover:border-line-strong text-[11px] font-mono text-muted hover:text-text transition-colors shadow-lg cursor-pointer"
        >
          <span>Legend</span>
          <ChevronUp className="w-3 h-3" />
        </button>
      ) : (
        <div className="w-[210px] rounded-md border border-line bg-surface/95 shadow-xl text-[11px] font-mono overflow-hidden">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="w-full px-2.5 py-1.5 border-b border-line bg-raised/70 flex items-center justify-between text-[10px] uppercase tracking-wider text-muted hover:text-text cursor-pointer"
          >
            <span>Legend</span>
            <ChevronDown className="w-3 h-3" />
          </button>

          <div className="p-2.5 space-y-2.5">
            <div className="space-y-1">
              <div className="text-[9px] uppercase tracking-wider text-subtle">
                Relationships
              </div>
              {Object.values(RELATIONSHIP_STYLE_META).map(rel => {
                const isPresent =
                  availableEdgeKinds.length === 0 ||
                  availableEdgeKinds.some(k => k.kind === rel.kind) ||
                  ['calls', 'imports', 'inherits', 'defines'].includes(rel.kind);
                if (!isPresent) return null;
                return (
                  <div key={rel.kind} className="flex items-center gap-2">
                    <span
                      className="w-4 h-0.5 rounded-full shrink-0"
                      style={{
                        backgroundColor: rel.dashed ? 'transparent' : rel.stroke,
                        borderBottom: rel.dashed ? `1.5px dashed ${rel.stroke}` : undefined,
                      }}
                    />
                    <span className="text-muted text-[10px]">{rel.label}</span>
                  </div>
                );
              })}
              <div className="flex items-center gap-2 pt-0.5">
                <span
                  className="w-4 shrink-0"
                  style={{ borderBottom: `1.5px dashed ${UNRESOLVED_EDGE_STYLE.stroke}` }}
                />
                <span className="text-subtle text-[10px]">UNRESOLVED</span>
              </div>
            </div>

            <div className="pt-2 border-t border-line space-y-1">
              <div className="text-[9px] uppercase tracking-wider text-subtle">
                Nodes
              </div>
              <div className="grid grid-cols-2 gap-1 text-[10px] text-muted">
                {(['file', 'class', 'function', 'method', 'interface', 'import'] as const).map(
                  k => (
                    <div key={k} className="flex items-center gap-1.5">
                      <span
                        className="w-2 h-2 rounded-[2px] shrink-0"
                        style={{ backgroundColor: NODE_STYLE_META[k].accentHex }}
                      />
                      <span className="truncate">{NODE_STYLE_META[k].label}</span>
                    </div>
                  )
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

// ─── Main Graph View Implementation ──────────────────────────────────────────

const GraphViewInner: React.FC = () => {
  const navigate = useNavigate();
  const { fitView, setCenter } = useReactFlow();
  const { setGraphSelection, setImpactTargets, selectedRepo } = useAppStore();

  const { repoId: routeRepoId } = useParams<{ repoId: string }>();
  const repoId = routeRepoId
    ? decodeURIComponent(routeRepoId)
    : selectedRepo?.full_name || selectedRepo?.id || selectedRepo?.repo_name || 'default';
  const repoDisplayName =
    selectedRepo?.repo_name || selectedRepo?.full_name || repoId || 'repository';

  const [viewMode, setViewMode] = useState<GraphViewMode>('files');
  const [layoutMode, setLayoutMode] = useState<GraphLayoutMode>('dependency');
  const [reloadKey, setReloadKey] = useState(0);
  const [indexing, setIndexing] = useState(false);
  const [indexError, setIndexError] = useState<string | null>(null);

  const apiMode = viewMode === 'symbols' ? 'symbol' : 'file';
  const requestKey = `${repoId}::${apiMode}::${reloadKey}`;

  const [fetchState, setFetchState] = useState<FetchState>({
    key: '',
    graph: { nodes: [], edges: [] },
    stats: null,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;
    Promise.all([getGraph(repoId, apiMode), getRepoStats(repoId)])
      .then(([graph, stats]) => {
        if (!cancelled) {
          setFetchState({ key: requestKey, graph, stats, error: null });
        }
      })
      .catch(err => {
        if (!cancelled) {
          setFetchState({
            key: requestKey,
            graph: { nodes: [], edges: [] },
            stats: null,
            error: extractErrMessage(err, 'Failed to load graph data'),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, apiMode, requestKey]);

  const loading = fetchState.key !== requestKey;
  const error = fetchState.key === requestKey ? fetchState.error : null;
  const graphData = fetchState.graph;
  const stats = fetchState.stats;

  // Controls & filters
  const [controlsOpen, setControlsOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatchIdx, setSearchMatchIdx] = useState(0);
  const [filters, setFilters] = useState<GraphFilterState>(createDefaultGraphFilters);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());

  // Selection, hover & Focus Mode state
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedItemDetail, setSelectedItemDetail] = useState<SelectedGraphItem | null>(null);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const [focusDepth, setFocusDepth] = useState<1 | 2>(1);
  const [focusDirection, setFocusDirection] = useState<FocusDirection>('both');
  const [hoveredNode, setHoveredNode] = useState<HoveredNodeInfo | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<HoveredEdgeInfo | null>(null);
  const [layoutResetToken, setLayoutResetToken] = useState(0);

  // Persist user-dragged node positions across selection/hover updates
  const [customPositions, setCustomPositions] = useState<
    Record<string, { x: number; y: number }>
  >({});

  // Build filtered logical graph
  const interactiveMode: 'files' | 'symbols' =
    viewMode === 'symbols' ? 'symbols' : 'files';

  const prepared = useMemo(() => {
    const activeCollapsed = layoutMode === 'architecture' ? collapsedFolders : undefined;
    return buildFilteredGraph(graphData, interactiveMode, filters, activeCollapsed);
  }, [graphData, interactiveMode, filters, layoutMode, collapsedFolders]);

  // Apply Focus Mode isolation if active
  const focusedSubgraph = useMemo(() => {
    if (!focusTarget) {
      return {
        nodes: prepared.nodes,
        edges: prepared.edges,
        distances: null as Map<string, number> | null,
      };
    }

    const { visibleIds, distances } = computeFocusNeighborhood(
      prepared.nodes,
      prepared.edges,
      focusTarget,
      focusDepth,
      focusDirection
    );

    if (visibleIds.size === 0) {
      return {
        nodes: prepared.nodes,
        edges: prepared.edges,
        distances: null as Map<string, number> | null,
      };
    }

    return {
      nodes: prepared.nodes.filter(n => visibleIds.has(n.id)),
      edges: prepared.edges.filter(e => visibleIds.has(e.source) && visibleIds.has(e.target)),
      distances,
    };
  }, [prepared.nodes, prepared.edges, focusTarget, focusDepth, focusDirection]);

  // Fast node lookup
  const logicalNodeMap = useMemo(() => {
    const m = new Map<string, LogicalNode>();
    focusedSubgraph.nodes.forEach(n => m.set(n.id, n));
    return m;
  }, [focusedSubgraph.nodes]);

  // Toggle folder collapse/expand
  const handleToggleFolder = useCallback((folderKey: string) => {
    setCollapsedFolders(prev => {
      const next = new Set(prev);
      if (next.has(folderKey)) next.delete(folderKey);
      else next.add(folderKey);
      return next;
    });
  }, []);

  // Reset layout positions
  const handleResetLayout = useCallback(() => {
    setCustomPositions({});
    setLayoutResetToken(t => t + 1);
    setTimeout(() => {
      fitView({ padding: 0.14, duration: 300 });
    }, 60);
  }, [fitView]);

  // Step 1: Compute base coordinates ONLY when graph structure or layout changes (not on hover/select)
  const baseLayout = useMemo(() => {
    void layoutResetToken;
    return computeGraphLayout(
      focusedSubgraph.nodes,
      focusedSubgraph.edges,
      layoutMode
    );
  }, [focusedSubgraph.nodes, focusedSubgraph.edges, layoutMode, layoutResetToken]);

  // Compute selection neighbors cleanly for dimming/highlighting
  const activeNeighborSet = useMemo(() => {
    const activeId = hoveredNode?.id || selectedNodeId;
    if (!activeId) return new Set<string>();
    const ns = new Set<string>();
    focusedSubgraph.edges.forEach(e => {
      if (e.source === activeId) ns.add(e.target);
      if (e.target === activeId) ns.add(e.source);
    });
    return ns;
  }, [hoveredNode?.id, selectedNodeId, focusedSubgraph.edges]);

  // Compute search matches
  const matchingNodeIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return focusedSubgraph.nodes
      .filter(
        n =>
          n.label.toLowerCase().includes(q) ||
          n.filePath.toLowerCase().includes(q) ||
          n.symbols.some(s => s.name.toLowerCase().includes(q))
      )
      .map(n => n.id);
  }, [searchQuery, focusedSubgraph.nodes]);

  const matchingNodeSet = useMemo(() => new Set(matchingNodeIds), [matchingNodeIds]);

  const handleJumpToNextMatch = useCallback(() => {
    if (matchingNodeIds.length === 0) return;
    const idx = searchMatchIdx % matchingNodeIds.length;
    const targetId = matchingNodeIds[idx];
    const absPos = baseLayout.absolutePositions[targetId];
    const custom = customPositions[`${interactiveMode}:${layoutMode}:${targetId}`];
    const pos = custom || absPos;
    if (pos) {
      setCenter(
        pos.x + (absPos?.width || 224) / 2,
        pos.y + (absPos?.height || 64) / 2,
        { zoom: 1.05, duration: 320 }
      );
    }
    setSelectedNodeId(targetId);
    setSelectedNodeIds([targetId]);
    setSearchMatchIdx(prev => prev + 1);
  }, [matchingNodeIds, searchMatchIdx, baseLayout.absolutePositions, customPositions, interactiveMode, layoutMode, setCenter]);

  // Step 2: Project interaction visual states onto baseLayout without recalculating positions
  const projectedNodes = useMemo(() => {
    const highlightAnchor = hoveredNode?.id || selectedNodeId;
    const hasSearch = matchingNodeSet.size > 0;

    return baseLayout.nodes.map(node => {
      const dragKey = `${interactiveMode}:${layoutMode}:${node.id}`;
      const dragged = customPositions[dragKey];
      const position = dragged || node.position;

      if (node.type === 'swimlaneGroup') {
        return {
          ...node,
          position,
          data: {
            ...node.data,
            onToggleFolder: handleToggleFolder,
          },
        };
      }

      const isSelected = selectedNodeIds.includes(node.id) || selectedNodeId === node.id;
      const isFocusedTarget = focusTarget === node.id;
      const isNeighbor = activeNeighborSet.has(node.id);
      const isSearchMatch = matchingNodeSet.has(node.id);
      const isDimmed = Boolean(
        (highlightAnchor &&
          node.id !== highlightAnchor &&
          !isNeighbor &&
          !isSelected &&
          !isFocusedTarget) ||
          (!highlightAnchor && hasSearch && !isSearchMatch)
      );

      return {
        ...node,
        position,
        selected: isSelected,
        data: {
          ...node.data,
          isSelected,
          isFocusedTarget,
          isNeighbor,
          isDimmed,
          isSearchMatch,
          onToggleFolder: handleToggleFolder,
        },
      };
    });
  }, [
    baseLayout.nodes,
    customPositions,
    interactiveMode,
    layoutMode,
    hoveredNode?.id,
    selectedNodeId,
    selectedNodeIds,
    focusTarget,
    activeNeighborSet,
    matchingNodeSet,
    handleToggleFolder,
  ]);

  const projectedEdges = useMemo(() => {
    const highlightAnchor = hoveredNode?.id || selectedNodeId;

    return baseLayout.edges.map(edge => {
      const isHovered = hoveredEdge?.edgeId === edge.id;
      const touchesActive = Boolean(
        highlightAnchor && (edge.source === highlightAnchor || edge.target === highlightAnchor)
      );
      const isActive = isHovered || touchesActive;
      const isDimmed = Boolean(highlightAnchor && !isActive);

      return {
        ...edge,
        animated: isActive && edge.data?.primaryKind === 'calls',
        zIndex: isActive ? 15 : 0,
        data: {
          ...edge.data,
          isHovered,
          isSelected: touchesActive,
          isDimmed,
        },
        style: {
          ...edge.style,
          strokeWidth: isHovered ? 2.4 : isActive ? 2 : 1.4,
          opacity: isActive ? 0.96 : isDimmed ? 0.08 : 0.42,
        },
      };
    });
  }, [baseLayout.edges, hoveredNode?.id, selectedNodeId, hoveredEdge?.edgeId]);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(projectedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(projectedEdges);

  useEffect(() => {
    setNodes(projectedNodes);
  }, [projectedNodes, setNodes]);

  useEffect(() => {
    setEdges(projectedEdges);
  }, [projectedEdges, setEdges]);

  // Fit viewport ONLY on structural layout transitions (not selection/hover)
  const layoutFitSignature = `${repoId}|${viewMode}|${layoutMode}|${focusTarget || ''}|${focusDepth}|${focusDirection}|${collapsedFolders.size}|${focusedSubgraph.nodes.length}|${layoutResetToken}`;
  useEffect(() => {
    if (viewMode === 'architecture' || loading || focusedSubgraph.nodes.length === 0) return;
    const timer = setTimeout(() => {
      fitView({ padding: 0.14, duration: 280 });
    }, 80);
    return () => clearTimeout(timer);
  }, [layoutFitSignature, viewMode, loading, focusedSubgraph.nodes.length, fitView]);

  // Escape exits focus / clears selection
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedNodeId || selectedItemDetail) {
          setSelectedNodeId(null);
          setSelectedNodeIds([]);
          setSelectedItemDetail(null);
          setGraphSelection(null);
        } else if (focusTarget) {
          setFocusTarget(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedNodeId, selectedItemDetail, focusTarget, setGraphSelection]);

  // Index / Refresh action
  const handleIndexRepository = async () => {
    if (!repoId || repoId === 'default') return;
    setIndexing(true);
    setIndexError(null);
    try {
      const result = await indexRepository(repoId);
      setIndexError(result.warnings?.join(' ') || null);
      setCustomPositions({});
      setReloadKey(k => k + 1);
    } catch (err: unknown) {
      setIndexError(extractErrMessage(err, 'Failed to index repository'));
    } finally {
      setIndexing(false);
    }
  };

  // Helper: build drawer detail for any logical node
  const inspectLogicalNode = useCallback(
    (nodeId: string) => {
      const lNode = logicalNodeMap.get(nodeId) || prepared.nodes.find(n => n.id === nodeId);
      if (!lNode) return;

      setSelectedNodeId(lNode.id);
      setSelectedNodeIds([lNode.id]);
      setGraphSelection(lNode.id);

      const incoming: SelectedGraphRelationship[] = [];
      const outgoing: SelectedGraphRelationship[] = [];

      prepared.edges.forEach(e => {
        if (e.target === lNode.id) {
          const src = prepared.nodes.find(n => n.id === e.source);
          incoming.push({
            nodeId: e.source,
            label: src?.label || e.source.split('/').pop() || e.source,
            file: src?.filePath || e.source,
            line: e.line || undefined,
            kind: e.primaryKind,
            resolved: e.resolved,
          });
        }
        if (e.source === lNode.id) {
          const tgt = prepared.nodes.find(n => n.id === e.target);
          outgoing.push({
            nodeId: e.target,
            label: tgt?.label || e.target.split('/').pop() || e.target,
            file: tgt?.filePath || e.target,
            line: e.line || undefined,
            kind: e.primaryKind,
            resolved: e.resolved,
          });
        }
      });

      setSelectedItemDetail({
        id: lNode.id,
        name: lNode.label,
        path: lNode.filePath || lNode.id,
        type: lNode.kind,
        startLine: lNode.startLine,
        endLine: lNode.endLine,
        language: lNode.language,
        signature: lNode.signature,
        docstring: lNode.docstring,
        summary: lNode.description,
        symbols: lNode.symbols,
        incoming,
        outgoing,
      });

      const isDemo =
        !repoId || repoId === 'my-store' || repoId === 'repo-1' || repoId === 'default';
      if (!lNode.isCollapsedCluster && (!USE_MOCKS || !isDemo) && repoId && repoId !== 'default') {
        getNodeDetail(lNode.id, repoId)
          .then(detail => {
            if (!detail || !detail.node) return;
            setSelectedItemDetail(prev => {
              if (!prev || prev.id !== lNode.id) return prev;
              const inc = [...prev.incoming];
              const out = [...prev.outgoing];

              const appendUnique = (
                list: SelectedGraphRelationship[],
                sourceNodes: typeof detail.callers,
                kind: string
              ) => {
                (sourceNodes || []).forEach(relNode => {
                  const lbl = relNode.label || relNode.id.split(':').pop() || relNode.id;
                  if (!list.some(x => x.nodeId === relNode.id || (x.label === lbl && x.kind === kind))) {
                    list.push({
                      nodeId: relNode.id,
                      label: lbl,
                      file: relNode.file || relNode.id,
                      line: relNode.start_line || undefined,
                      kind,
                      resolved: true,
                    });
                  }
                });
              };

              appendUnique(inc, detail.callers, 'calls');
              appendUnique(inc, detail.imported_by, 'imports');
              appendUnique(inc, detail.inherited_by, 'inherits');
              appendUnique(out, detail.callees, 'calls');
              appendUnique(out, detail.imports, 'imports');
              appendUnique(out, detail.inherits, 'inherits');

              return {
                ...prev,
                startLine: detail.node.start_line ?? prev.startLine,
                endLine: detail.node.end_line ?? prev.endLine,
                signature: detail.node.signature || prev.signature,
                docstring: detail.node.docstring || prev.docstring,
                summary: detail.node.description || prev.summary,
                sourceSnippet: detail.source_snippet || prev.sourceSnippet,
                incoming: inc,
                outgoing: out,
              };
            });
          })
          .catch(() => {
            // Keep existing local graph relationships if detail lookup misses
          });
      }
    },
    [logicalNodeMap, prepared.nodes, prepared.edges, repoId, setGraphSelection]
  );

  // Canvas event handlers
  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      if (node.type === 'swimlaneGroup') return;
      inspectLogicalNode(node.id);
    },
    [inspectLogicalNode]
  );

  const onNodeDoubleClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      if (node.type === 'swimlaneGroup') return;
      inspectLogicalNode(node.id);
      setFocusTarget(prev => (prev === node.id ? null : node.id));
    },
    [inspectLogicalNode]
  );

  const onNodeDragStop = useCallback<OnNodeDrag>(
    (_, node) => {
      if (node.type === 'swimlaneGroup') return;
      const key = `${interactiveMode}:${layoutMode}:${node.id}`;
      setCustomPositions(prev => ({
        ...prev,
        [key]: { x: node.position.x, y: node.position.y },
      }));
    },
    [interactiveMode, layoutMode]
  );

  const onNodeMouseEnter = useCallback(
    (event: React.MouseEvent, node: Node) => {
      if (node.type === 'swimlaneGroup') return;
      const lNode = logicalNodeMap.get(node.id);
      if (!lNode) return;
      setHoveredNode({
        id: lNode.id,
        label: lNode.label,
        kind: lNode.kind,
        filePath: lNode.filePath,
        startLine: lNode.startLine,
        inDegree: lNode.inDegree,
        outDegree: lNode.outDegree,
        signature: lNode.signature,
        docstring: lNode.docstring,
        isCollapsedCluster: lNode.isCollapsedCluster,
        collapsedFilesCount: lNode.collapsedFilesCount,
        x: event.clientX,
        y: event.clientY,
      });
    },
    [logicalNodeMap]
  );

  const onNodeMouseMove = useCallback((event: React.MouseEvent) => {
    setHoveredNode(prev => (prev ? { ...prev, x: event.clientX, y: event.clientY } : null));
  }, []);

  const onNodeMouseLeave = useCallback(() => {
    setHoveredNode(null);
  }, []);

  const onEdgeMouseEnter = useCallback((event: React.MouseEvent, edge: Edge) => {
    const d = (edge.data || {}) as Record<string, unknown>;
    setHoveredEdge({
      edgeId: edge.id,
      sourceName: String(d.sourceName || edge.source),
      targetName: String(d.targetName || edge.target),
      primaryKind: String(d.primaryKind || 'calls'),
      summary: String(d.summary || 'Direct relationship'),
      resolved: d.resolved !== false,
      line: typeof d.line === 'number' ? d.line : 0,
      x: event.clientX,
      y: event.clientY,
    });
  }, []);

  const onEdgeMouseMove = useCallback((event: React.MouseEvent) => {
    setHoveredEdge(prev => (prev ? { ...prev, x: event.clientX, y: event.clientY } : null));
  }, []);

  const onEdgeMouseLeave = useCallback(() => {
    setHoveredEdge(null);
  }, []);

  const onEdgeClick = useCallback(
    (_: React.MouseEvent, edge: Edge) => {
      setHoveredEdge(null);
      setSelectedNodeId(edge.source);
      setSelectedNodeIds([edge.source, edge.target]);
      const d = (edge.data || {}) as Record<string, unknown>;
      const srcNode = logicalNodeMap.get(edge.source);
      const tgtNode = logicalNodeMap.get(edge.target);

      setSelectedItemDetail({
        id: edge.id,
        name: `${srcNode?.label || edge.source} → ${tgtNode?.label || edge.target}`,
        path: `${srcNode?.filePath || edge.source} → ${tgtNode?.filePath || edge.target}`,
        type: 'edge',
        summary: String(d.summary || 'Dependency relationship'),
        incoming: [],
        outgoing: [
          {
            nodeId: edge.target,
            label: tgtNode?.label || edge.target,
            file: tgtNode?.filePath || edge.target,
            line: typeof d.line === 'number' && d.line > 0 ? d.line : undefined,
            kind: String(d.primaryKind || 'calls'),
            resolved: d.resolved !== false,
          },
        ],
      });
    },
    [logicalNodeMap]
  );

  const onPaneClick = useCallback(() => {
    setSelectedNodeId(null);
    setSelectedNodeIds([]);
    setSelectedItemDetail(null);
    setGraphSelection(null);
  }, [setGraphSelection]);

  const onSelectionChange = useCallback((params: OnSelectionChangeParams) => {
    const sel = params.nodes.filter(n => n.type === 'fileCard').map(n => n.id);
    if (sel.length > 0) {
      setSelectedNodeIds(sel);
      if (sel.length === 1) setSelectedNodeId(sel[0]);
    }
  }, []);

  const handleToggleNodeKind = (kind: SymbolKind) => {
    setFilters(prev => {
      const next = new Set(prev.enabledNodeKinds);
      if (next.has(kind)) {
        if (next.size > 1) next.delete(kind);
      } else {
        next.add(kind);
      }
      return { ...prev, enabledNodeKinds: next };
    });
  };

  const handleResetFilters = () => {
    setFilters(createDefaultGraphFilters());
    setCollapsedFolders(new Set());
    setSearchQuery('');
    setFocusTarget(null);
  };

  const isRepoEmpty =
    !loading &&
    !error &&
    graphData.nodes.length === 0 &&
    prepared.allFiles.length === 0;

  const isFilteredEmpty =
    !loading &&
    !error &&
    !isRepoEmpty &&
    focusedSubgraph.nodes.length === 0;

  const handleSwitchFromArchitecture = useCallback(
    (dirPrefix?: string) => {
      setViewMode('files');
      setLayoutMode('architecture');
      if (dirPrefix) {
        setSearchQuery(dirPrefix);
      }
    },
    []
  );

  const nodeKindCountsMap = useMemo(() => {
    const m = new Map<SymbolKind, number>();
    prepared.availableNodeKinds.forEach(entry => m.set(entry.kind, entry.count));
    return m;
  }, [prepared.availableNodeKinds]);

  const edgeKindCountsMap = useMemo(() => {
    const m = new Map<EdgeKind, number>();
    prepared.availableEdgeKinds.forEach(entry => m.set(entry.kind, entry.count));
    return m;
  }, [prepared.availableEdgeKinds]);

  const footerEdgeCount = focusedSubgraph.edges.length;
  const footerNodeCount = focusedSubgraph.nodes.length;

  return (
    <div className="flex-1 flex flex-col h-full bg-bg overflow-hidden select-none relative font-sans">
      {/* ── Primary Header Bar ─────────────────────────────────────────────── */}
      <div className="h-11 px-3.5 bg-surface border-b border-line flex items-center justify-between shrink-0 z-20 gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-baseline gap-2 shrink-0">
            <h1 className="text-sm font-semibold text-text tracking-tight">Graph</h1>
            {!loading && !error && (
              <span className="text-[11px] font-mono text-subtle">
                {footerNodeCount} nodes · {footerEdgeCount} edges
              </span>
            )}
          </div>

          <SegmentedControl
            name="graph-granularity"
            options={[
              { value: 'files', label: 'Files', icon: <Layers className="w-3.5 h-3.5" /> },
              { value: 'symbols', label: 'Symbols', icon: <Network className="w-3.5 h-3.5" /> },
              {
                value: 'architecture',
                label: 'Architecture',
                icon: <Workflow className="w-3.5 h-3.5" />,
              },
            ]}
            value={viewMode}
            onChange={val => {
              setViewMode(val as GraphViewMode);
              setSelectedNodeId(null);
              setSelectedNodeIds([]);
              setSelectedItemDetail(null);
              setFocusTarget(null);
            }}
            size="sm"
          />

          {viewMode !== 'architecture' && (
            <SegmentedControl
              name="graph-layout"
              options={[
                { value: 'dependency', label: 'Dependency' },
                { value: 'architecture', label: 'Clusters' },
                { value: 'network', label: 'Network' },
              ]}
              value={layoutMode}
              onChange={val => setLayoutMode(val as GraphLayoutMode)}
              size="sm"
            />
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {stats && viewMode !== 'architecture' && (
            <div className="hidden xl:flex items-center gap-1.5 px-2 py-1 rounded border border-line bg-ide font-mono text-[10px] text-muted">
              <span>{stats.files_count} files</span>
              <span className="text-line-strong">·</span>
              <span>{stats.symbols_count} symbols</span>
              <span className="text-line-strong">·</span>
              <span>{stats.edges_count} rels</span>
            </div>
          )}

          {repoId && repoId !== 'default' && (
            <Button
              variant="secondary"
              size="sm"
              disabled={indexing || loading}
              onClick={handleIndexRepository}
              leftIcon={
                indexing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )
              }
            >
              {indexing ? 'Indexing...' : 'Re-index'}
            </Button>
          )}

          {viewMode !== 'architecture' && (
            <Button
              variant={controlsOpen ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setControlsOpen(prev => !prev)}
              leftIcon={<SlidersHorizontal className="w-3.5 h-3.5" />}
            >
              Filters
            </Button>
          )}
        </div>
      </div>

      {/* ── Secondary Compact Canvas Toolbar (Files & Symbols) ──────────────── */}
      {viewMode !== 'architecture' && (
        <div className="min-h-[38px] px-3.5 py-1 bg-ide border-b border-line flex items-center justify-between gap-2 flex-wrap shrink-0 z-20">
          {/* Node-type filter pills & search jump */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {ALL_NODE_KINDS.filter(k => (nodeKindCountsMap.get(k) || 0) > 0).map(kind => {
              const meta = NODE_STYLE_META[kind];
              const count = nodeKindCountsMap.get(kind) || 0;
              const active = filters.enabledNodeKinds.has(kind);
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => handleToggleNodeKind(kind)}
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-mono transition-colors cursor-pointer ${
                    active
                      ? 'bg-raised border-line-strong text-text'
                      : 'bg-transparent border-line/60 text-subtle opacity-55 hover:opacity-85'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-[2px]"
                    style={{ backgroundColor: meta.accentHex }}
                  />
                  <span>{meta.label}</span>
                  <span className="text-[10px] text-subtle">{count}</span>
                </button>
              );
            })}

            {matchingNodeIds.length > 0 && (
              <button
                type="button"
                onClick={handleJumpToNextMatch}
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-ember/40 bg-ember/10 text-ember text-[11px] font-mono hover:bg-ember/20 transition-colors cursor-pointer"
                title="Jump camera to matching node"
              >
                <Search className="w-3 h-3" />
                <span>{matchingNodeIds.length} match{matchingNodeIds.length > 1 ? 'es' : ''}</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Focus Mode Active Controls */}
          {focusTarget ? (
            <div className="flex items-center gap-2 font-mono text-[11px]">
              <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-green-soft/60 border border-green/40 text-green-bright">
                <Crosshair className="w-3 h-3" />
                <span className="font-semibold max-w-[140px] truncate">
                  {logicalNodeMap.get(focusTarget)?.label || focusTarget.split('/').pop()}
                </span>
              </div>

              <div className="inline-flex rounded border border-line bg-surface overflow-hidden">
                {([1, 2] as const).map(d => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setFocusDepth(d)}
                    className={`px-2 py-0.5 text-[10px] cursor-pointer transition-colors ${
                      focusDepth === d ? 'bg-raised text-text font-semibold' : 'text-subtle hover:text-muted'
                    }`}
                  >
                    {d} hop{d > 1 ? 's' : ''}
                  </button>
                ))}
              </div>

              <div className="inline-flex rounded border border-line bg-surface overflow-hidden">
                {([
                  ['both', 'All'],
                  ['incoming', 'In'],
                  ['outgoing', 'Out'],
                ] as const).map(([dir, lbl]) => (
                  <button
                    key={dir}
                    type="button"
                    onClick={() => setFocusDirection(dir)}
                    className={`px-2 py-0.5 text-[10px] cursor-pointer transition-colors ${
                      focusDirection === dir
                        ? 'bg-raised text-text font-semibold'
                        : 'text-subtle hover:text-muted'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setFocusTarget(null)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-line bg-surface hover:bg-raised text-muted hover:text-text text-[10px] cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>Exit focus</span>
              </button>
            </div>
          ) : (
            <div className="hidden md:flex items-center gap-2 text-[11px] font-mono text-subtle">
              <span>Click node to inspect · Double-click to focus</span>
            </div>
          )}
        </div>
      )}

      {/* ── Main Content Body ─────────────────────────────────────────────── */}
      {viewMode === 'architecture' ? (
        <Suspense fallback={<p role="status" className="p-4 text-sm text-muted">Loading architecture view…</p>}>
          <ArchitectureView
          graphData={graphData}
          loading={loading}
          error={error}
          onRetry={() => setReloadKey(k => k + 1)}
          onSwitchToFileGraph={handleSwitchFromArchitecture}
          repoDisplayName={repoDisplayName}
          />
        </Suspense>
      ) : (
        <div className="flex-1 flex overflow-hidden relative">
          <GraphControlsSidebar
            isOpen={controlsOpen}
            onToggleOpen={() => setControlsOpen(false)}
            filters={filters}
            onChangeFilters={setFilters}
            folderStructure={prepared.folderStructure}
            edgeKindCounts={edgeKindCountsMap}
            hiddenNoiseCount={prepared.hiddenNoiseCount}
            hiddenTestsCount={prepared.hiddenTestsCount}
            searchQuery={searchQuery}
            onSearchChange={q => {
              setSearchQuery(q);
              setSearchMatchIdx(0);
            }}
            onSelectAllFiles={() => setFilters({ ...filters, selectedFilePaths: null })}
            onSelectNoneFiles={() =>
              setFilters({ ...filters, selectedFilePaths: new Set() })
            }
          />

          {/* React Flow Graph Canvas */}
          <main className="flex-1 h-full w-full relative overflow-hidden bg-bg">
            {loading && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-bg/90">
                <Skeleton className="h-52 w-[420px] rounded-lg" />
                <div className="text-xs font-mono text-subtle">
                  Loading dependency graph...
                </div>
              </div>
            )}

            {error && !loading && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-bg p-6">
                <ErrorState
                  title="Graph loading failed"
                  whatHappened={error}
                  onRetry={() => setReloadKey(k => k + 1)}
                />
              </div>
            )}

            {isRepoEmpty && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-bg text-center px-6">
                <div className="w-12 h-12 rounded-lg bg-surface border border-line flex items-center justify-center">
                  {indexing ? (
                    <Loader2 className="w-6 h-6 text-green-bright animate-spin" />
                  ) : (
                    <GitBranch className="w-6 h-6 text-subtle" />
                  )}
                </div>
                <div className="space-y-1.5 max-w-md">
                  <h3 className="text-sm font-semibold text-text">
                    {indexing ? 'Indexing repository...' : 'No graph data indexed'}
                  </h3>
                  <p className="text-xs text-muted leading-relaxed">
                    {indexing
                      ? `Parsing source files and indexing relationships for ${repoDisplayName}.`
                      : repoId && repoId !== 'default'
                      ? `${repoId} currently has no indexed nodes in the knowledge graph.`
                      : 'Select an indexed repository to inspect its dependency graph.'}
                  </p>
                  {indexError && (
                    <div className="mt-2 p-2.5 rounded bg-danger/10 border border-danger/30 text-danger text-xs text-left font-mono">
                      {indexError}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2.5">
                  {repoId && repoId !== 'default' && (
                    <Button
                      variant="white"
                      size="sm"
                      disabled={indexing}
                      onClick={handleIndexRepository}
                    >
                      {indexing ? 'Indexing...' : 'Index repository'}
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={indexing}
                    onClick={() => navigate('/repos')}
                  >
                    Repositories
                  </Button>
                </div>
              </div>
            )}

            {isFilteredEmpty && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-bg text-center px-6">
                <AlertTriangle className="w-7 h-7 text-ember" />
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-text">
                    No nodes match the active filters
                  </h3>
                  <p className="text-xs text-muted">
                    Adjust file selection, noise toggles, or relationship filters.
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleResetFilters}
                  leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                >
                  Reset filters
                </Button>
              </div>
            )}

            {!loading &&
              !error &&
              !isRepoEmpty &&
              !isFilteredEmpty &&
              focusedSubgraph.edges.length === 0 && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded border border-line bg-surface/95 text-muted font-mono text-[11px] flex items-center gap-2 shadow-lg pointer-events-none">
                  <AlertTriangle className="w-3.5 h-3.5 text-ember shrink-0" />
                  <span>No relationships match the active filters.</span>
                </div>
              )}

            <ReactFlow
              nodes={nodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeClick={onNodeClick}
              onNodeDoubleClick={onNodeDoubleClick}
              onNodeDragStop={onNodeDragStop}
              onNodeMouseEnter={onNodeMouseEnter}
              onNodeMouseMove={onNodeMouseMove}
              onNodeMouseLeave={onNodeMouseLeave}
              onEdgeMouseEnter={onEdgeMouseEnter}
              onEdgeMouseMove={onEdgeMouseMove}
              onEdgeMouseLeave={onEdgeMouseLeave}
              onEdgeClick={onEdgeClick}
              onPaneClick={onPaneClick}
              onSelectionChange={onSelectionChange}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              minZoom={0.15}
              maxZoom={2.5}
              proOptions={{ hideAttribution: true }}
              className="bg-bg"
            >
              <Background
                color={CANVAS_PALETTE.gridDot}
                gap={24}
                size={1}
                variant={BackgroundVariant.Dots}
              />

              <CollapsibleLegend availableEdgeKinds={prepared.availableEdgeKinds} />
              <GraphCanvasControls onResetLayout={handleResetLayout} />
            </ReactFlow>

            {/* Compact Node Hover Tooltip */}
            {hoveredNode && !hoveredEdge && (
              <div
                className="fixed z-50 pointer-events-none -translate-x-1/2 -translate-y-full px-3 py-2 rounded-md bg-surface/95 border border-line-strong shadow-2xl text-text text-xs font-sans min-w-[210px] max-w-[320px]"
                style={clampTooltipPos(hoveredNode.x, hoveredNode.y)}
              >
                <div className="flex items-center justify-between gap-2 pb-1 mb-1 border-b border-line">
                  <span className="font-mono font-semibold text-text truncate">
                    {hoveredNode.label}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-raised border border-line text-[9px] font-mono uppercase text-muted shrink-0">
                    {hoveredNode.isCollapsedCluster ? 'Folder' : hoveredNode.kind}
                  </span>
                </div>
                {hoveredNode.filePath && (
                  <div className="font-mono text-[10px] text-subtle truncate">
                    {hoveredNode.filePath}
                    {typeof hoveredNode.startLine === 'number' ? `:${hoveredNode.startLine}` : ''}
                  </div>
                )}
                <div className="mt-1 flex items-center gap-3 font-mono text-[10px] text-muted">
                  <span>↓ {hoveredNode.inDegree} in</span>
                  <span>↑ {hoveredNode.outDegree} out</span>
                  {hoveredNode.isCollapsedCluster && (
                    <span>{hoveredNode.collapsedFilesCount} items</span>
                  )}
                </div>
                {(hoveredNode.signature || hoveredNode.docstring) && (
                  <div className="mt-1.5 pt-1 border-t border-line font-mono text-[10px] text-subtle line-clamp-2">
                    {hoveredNode.signature || hoveredNode.docstring}
                  </div>
                )}
              </div>
            )}

            {/* Compact Edge Hover Tooltip */}
            {hoveredEdge && (
              <div
                className="fixed z-50 pointer-events-none -translate-x-1/2 -translate-y-full px-3 py-2 rounded-md bg-surface/95 border border-line-strong shadow-2xl text-text text-xs font-sans min-w-[200px] max-w-[320px]"
                style={clampTooltipPos(hoveredEdge.x, hoveredEdge.y)}
              >
                <div className="flex items-center justify-between gap-2 pb-1 mb-1 border-b border-line">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-green-bright">
                    {hoveredEdge.primaryKind}
                  </span>
                  {!hoveredEdge.resolved && (
                    <span className="font-mono text-[10px] text-ember">Unresolved</span>
                  )}
                </div>
                <div className="font-mono text-[11px] text-text truncate">
                  {hoveredEdge.sourceName} → {hoveredEdge.targetName}
                </div>
                <div className="mt-1 font-mono text-[10px] text-subtle">
                  {hoveredEdge.summary}
                  {hoveredEdge.line > 0 ? ` · L${hoveredEdge.line}` : ''}
                </div>
              </div>
            )}

            {/* Selected Node Action Pill */}
            {selectedNodeIds.length > 0 && (
              <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 px-3 py-1.5 rounded-md bg-surface border border-line-strong shadow-2xl flex items-center gap-2 font-mono text-[11px]">
                <span className="text-text font-medium truncate max-w-[140px]">
                  {selectedNodeIds.length === 1
                    ? logicalNodeMap.get(selectedNodeIds[0])?.label || selectedNodeIds[0]
                    : `${selectedNodeIds.length} selected`}
                </span>
                <div className="h-3.5 w-px bg-line" />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setFocusTarget(prev =>
                      prev === selectedNodeIds[0] ? null : selectedNodeIds[0]
                    )
                  }
                  leftIcon={<Crosshair className="w-3 h-3 text-green-bright" />}
                >
                  {focusTarget === selectedNodeIds[0] ? 'Exit focus' : 'Focus'}
                </Button>
                {selectedNodeIds.length === 2 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      navigate(
                        `/w/${encodeURIComponent(repoId)}/connections?source=${encodeURIComponent(
                          selectedNodeIds[0]
                        )}&target=${encodeURIComponent(selectedNodeIds[1])}`
                      )
                    }
                    leftIcon={<ArrowRightLeft className="w-3 h-3 text-slate" />}
                  >
                    Trace
                  </Button>
                )}
                <Button
                  variant="green"
                  size="sm"
                  onClick={() => {
                    const selectedLogical = logicalNodeMap.get(selectedNodeIds[0]);
                    const targetRef =
                      selectedLogical?.symbols?.[0]?.name ||
                      selectedLogical?.filePath ||
                      selectedNodeIds[0];
                    setImpactTargets([targetRef]);
                    navigate(
                      `/w/${encodeURIComponent(repoId)}/impact?target=${encodeURIComponent(
                        targetRef
                      )}`
                    );
                  }}
                  leftIcon={<ShieldAlert className="w-3 h-3" />}
                >
                  Impact
                </Button>
                <button
                  type="button"
                  onClick={onPaneClick}
                  className="text-subtle hover:text-text p-1 rounded cursor-pointer"
                  aria-label="Clear selection"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </main>

          {selectedItemDetail && (
            <GraphDetailsDrawer
              item={selectedItemDetail}
              isFocused={Boolean(focusTarget && focusTarget === selectedItemDetail.id)}
              onFocusNode={nodeId => setFocusTarget(nodeId)}
              onExitFocus={() => setFocusTarget(null)}
              onClose={onPaneClick}
              onSelectNode={inspectLogicalNode}
            />
          )}
        </div>
      )}

      {/* ── Footer ─────────────────────────────────────────────────────────── */}
      {viewMode !== 'architecture' && (
        <footer className="h-7 px-3.5 bg-surface border-t border-line flex items-center justify-between shrink-0 text-[11px] font-mono text-subtle z-20">
          <div className="flex items-center gap-3">
            <span>
              <span className="text-text font-medium">{footerNodeCount}</span> nodes
            </span>
            <span className="text-line-strong">·</span>
            <span>
              <span className="text-text font-medium">{footerEdgeCount}</span> edges
            </span>
            <span className="text-line-strong">·</span>
            <span className="text-muted capitalize">{layoutMode} layout</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="truncate max-w-[260px]">
              {selectedRepo?.full_name || repoDisplayName}
            </span>
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                error ? 'bg-danger' : loading ? 'bg-ember' : 'bg-green-bright'
              }`}
            />
          </div>
        </footer>
      )}
    </div>
  );
};

export const GraphViewPage: React.FC = () => {
  const { repoId } = useParams<{ repoId: string }>();
  return (
    <ReactFlowProvider>
      <GraphViewInner key={repoId || 'default'} />
    </ReactFlowProvider>
  );
};

export default GraphViewPage;
