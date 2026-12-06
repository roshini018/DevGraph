import React, { useMemo, useCallback, useEffect } from 'react';
import {
  ReactFlow,
  Background,
  Panel,
  useNodesState,
  useEdgesState,
  MarkerType,
  type Node,
  type Edge,
  BackgroundVariant,
  useReactFlow,
  ReactFlowProvider,
} from '@xyflow/react';
import { Target, Beaker, ShieldCheck, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import type { GraphEdge, GraphNode } from '../../../types/api';
import type { EnrichedFinding } from './types';
import { CANVAS_PALETTE, RELATIONSHIP_STYLE_META, UNRESOLVED_EDGE_STYLE } from '../graph/graphTheme';

interface ImpactGraphCanvasProps {
  targets: string[];
  findings: EnrichedFinding[];
  graphNodes?: GraphNode[];
  graphEdges?: GraphEdge[];
  onSelectNode: (nodeId: string) => void;
}

const GraphCanvasInner: React.FC<ImpactGraphCanvasProps> = ({
  targets,
  findings,
  graphNodes = [],
  graphEdges = [],
  onSelectNode,
}) => {
  const { fitView, zoomIn, zoomOut } = useReactFlow();

  const { initialNodes, initialEdges } = useMemo(() => {
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const drawnNodes = new Set<string>();
    const targetSet = new Set(targets);

    const resolveNodeMeta = (ref: string) =>
      graphNodes.find(
        n => n.id === ref || n.label === ref || n.id.endsWith(`:${ref}`) || n.file === ref
      );

    // 1. Target nodes in Column 0 (x = 40)
    targets.forEach((targetId, idx) => {
      drawnNodes.add(targetId);
      const symbolInfo = resolveNodeMeta(targetId);
      const label = symbolInfo?.label || (targetId.includes('/') ? targetId.split('/').pop() || targetId : targetId);
      const file = symbolInfo?.file || (targetId.includes('/') ? targetId : '');

      nodes.push({
        id: targetId,
        position: { x: 40, y: 60 + idx * 108 },
        data: {
          label: (
            <div className="p-3 bg-green-soft/35 border border-green-bright rounded-md shadow-lg min-w-[200px] max-w-[240px] font-sans">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-green-bright/15 text-green-bright text-[9px] font-mono font-bold tracking-wider uppercase border border-green-bright/40">
                  <Target className="w-2.5 h-2.5" />
                  Target
                </span>
                <span className="text-[10px] font-mono text-subtle truncate max-w-[80px]">
                  {symbolInfo?.kind || 'symbol'}
                </span>
              </div>
              <div className="font-mono text-xs font-semibold text-text truncate" title={label}>
                {label}
              </div>
              {file && (
                <div className="text-[10px] font-mono text-subtle truncate mt-0.5" title={file}>
                  {file.split('/').slice(-2).join('/')}
                </div>
              )}
            </div>
          ),
        },
        type: 'default',
        style: { background: 'transparent', border: 'none', padding: 0 },
      });
    });

    const testFindings = findings.filter(f => f.is_test);
    const nonTestFindings = findings.filter(f => !f.is_test);

    const hop1 = nonTestFindings.filter(f => f.distance === 1);
    const hop2 = nonTestFindings.filter(f => f.distance === 2);
    const hop3 = nonTestFindings.filter(f => f.distance >= 3);

    let maxY = Math.max(160, targets.length * 108);

    const placeColumn = (
      items: EnrichedFinding[],
      colX: number,
      hopLabel: string,
      borderClass: string,
      bgClass: string,
      textClass: string
    ) => {
      items.forEach((item, idx) => {
        if (drawnNodes.has(item.id)) return;
        drawnNodes.add(item.id);

        const yPos = 60 + idx * 108;
        if (yPos + 92 > maxY) maxY = yPos + 92;

        nodes.push({
          id: item.id,
          position: { x: colX, y: yPos },
          data: {
            label: (
              <div
                className={`p-3 rounded-md shadow-lg min-w-[200px] max-w-[240px] font-sans border transition-colors hover:border-line-strong cursor-pointer ${bgClass} ${borderClass}`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-mono font-bold tracking-wider uppercase border border-current/30 ${textClass}`}
                  >
                    {hopLabel}
                  </span>
                  {item.has_unresolved && (
                    <span className="text-[9px] font-mono text-ember font-semibold">
                      unresolved
                    </span>
                  )}
                </div>
                <div className="font-mono text-xs font-semibold text-text truncate" title={item.symbol}>
                  {item.symbol}
                </div>
                <div className="text-[10px] font-mono text-subtle truncate mt-0.5" title={item.file}>
                  {item.file.split('/').slice(-2).join('/')}
                  {item.line > 0 ? `:${item.line}` : ''}
                </div>
              </div>
            ),
          },
          type: 'default',
          style: { background: 'transparent', border: 'none', padding: 0 },
        });
      });
    };

    placeColumn(hop1, 320, 'Hop 1 (Direct)', 'border-terracotta', 'bg-surface', 'text-terracotta');
    placeColumn(hop2, 600, 'Hop 2', 'border-ember/70', 'bg-surface', 'text-ember');
    placeColumn(hop3, 880, 'Hop 3+', 'border-line-strong', 'bg-surface', 'text-muted');

    // 3. Related test lane below
    const testLaneY = maxY + 56;
    if (testFindings.length > 0) {
      nodes.push({
        id: 'test-group-header',
        position: { x: 40, y: testLaneY - 30 },
        data: {
          label: (
            <div className="flex items-center gap-2 text-xs font-mono font-semibold text-subtle uppercase tracking-wider">
              <Beaker className="w-3.5 h-3.5 text-muted" />
              <span>Related Tests ({testFindings.length})</span>
            </div>
          ),
        },
        type: 'default',
        selectable: false,
        draggable: false,
        style: { background: 'transparent', border: 'none', padding: 0 },
      });

      testFindings.forEach((test, idx) => {
        if (drawnNodes.has(test.id)) return;
        drawnNodes.add(test.id);

        const colIdx = idx % 4;
        const rowIdx = Math.floor(idx / 4);
        const testX = 40 + colIdx * 250;
        const testY = testLaneY + rowIdx * 98;

        nodes.push({
          id: test.id,
          position: { x: testX, y: testY },
          data: {
            label: (
              <div className="p-3 bg-surface border border-line-strong rounded-md shadow-lg min-w-[205px] max-w-[236px] font-sans hover:border-text transition-colors cursor-pointer">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-raised text-muted text-[9px] font-mono font-bold tracking-wider uppercase border border-line">
                    <Beaker className="w-2.5 h-2.5" />
                    Test
                  </span>
                  <span className="text-[10px] font-mono text-green-bright">
                    covers change
                  </span>
                </div>
                <div className="font-mono text-xs font-semibold text-text truncate" title={test.symbol}>
                  {test.symbol}
                </div>
                <div className="text-[10px] font-mono text-subtle truncate mt-0.5" title={test.file}>
                  {test.file.split('/').slice(-2).join('/')}
                  {test.line > 0 ? `:${test.line}` : ''}
                </div>
              </div>
            ),
          },
          type: 'default',
          style: { background: 'transparent', border: 'none', padding: 0 },
        });
      });
    }

    // 4. Real edges between drawn nodes from graphEdges + path edges from findings
    const addedEdgeKeys = new Set<string>();
    const mapToDrawnNode = (ref: string): string | null => {
      if (drawnNodes.has(ref)) return ref;
      const suffix = ref.includes(':') ? ref.split(':').pop() || ref : ref;
      if (drawnNodes.has(suffix)) return suffix;
      for (const drawn of drawnNodes) {
        if (drawn.endsWith(`:${ref}`) || drawn === suffix) return drawn;
      }
      return null;
    };

    const pushEdge = (
      id: string,
      source: string,
      target: string,
      kindLabel: string,
      line: number,
      resolved: boolean
    ) => {
      if (source === target) return;
      const pairKey = `${source}->${target}`;
      if (addedEdgeKeys.has(pairKey)) return;
      addedEdgeKeys.add(pairKey);

      const isTargetEndpoint = targetSet.has(target) || targetSet.has(source);
      const relMeta =
        RELATIONSHIP_STYLE_META[kindLabel as keyof typeof RELATIONSHIP_STYLE_META] ||
        RELATIONSHIP_STYLE_META.calls;
      const stroke = !resolved
        ? UNRESOLVED_EDGE_STYLE.stroke
        : isTargetEndpoint
        ? '#C46B4A'
        : relMeta.stroke;

      edges.push({
        id,
        source,
        target,
        type: 'smoothstep',
        label: line > 0 ? `${kindLabel} (L${line})` : kindLabel,
        labelStyle: {
          fill: '#A1A1A1',
          fontSize: 10,
          fontFamily: '"Geist Mono Variable", "Geist Mono", monospace',
          fontWeight: 500,
        },
        labelBgStyle: {
          fill: CANVAS_PALETTE.surface,
          fillOpacity: 0.92,
        },
        labelBgPadding: [4, 2],
        labelBgBorderRadius: 4,
        style: {
          stroke,
          strokeWidth: isTargetEndpoint ? 2 : 1.4,
          strokeDasharray: !resolved ? UNRESOLVED_EDGE_STYLE.dashArray : undefined,
          opacity: isTargetEndpoint ? 0.92 : 0.65,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          width: 14,
          height: 14,
        },
      });
    };

    for (const edge of graphEdges) {
      const s = mapToDrawnNode(edge.source);
      const t = mapToDrawnNode(edge.target);
      if (s && t) {
        pushEdge(`edge-${edge.id}`, s, t, edge.kind, edge.line || 0, edge.resolved);
      }
    }

    // Fallback for transitive hops returned in finding.path if omitted from truncated graphEdges
    for (const f of findings) {
      for (let i = 0; i < f.path.length - 1; i++) {
        const s = mapToDrawnNode(f.path[i]);
        const t = mapToDrawnNode(f.path[i + 1]);
        if (s && t) {
          pushEdge(`path-${s}->${t}`, s, t, 'depends', 0, !f.has_unresolved);
        }
      }
    }

    return { initialNodes: nodes, initialEdges: edges };
  }, [targets, findings, graphNodes, graphEdges]);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialEdges);

  useEffect(() => {
    setNodes(initialNodes);
    setEdges(initialEdges);
    const timer = setTimeout(() => {
      fitView({ padding: 0.18, duration: 280 });
    }, 60);
    return () => clearTimeout(timer);
  }, [initialNodes, initialEdges, setNodes, setEdges, fitView]);

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      if (node.id !== 'test-group-header') {
        onSelectNode(node.id);
      }
    },
    [onSelectNode]
  );

  return (
    <div className="relative w-full h-full bg-bg overflow-hidden select-none">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={handleNodeClick}
        fitView
        fitViewOptions={{ padding: 0.18 }}
        minZoom={0.2}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
        className="bg-bg"
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1}
          color={CANVAS_PALETTE.gridDot}
          className="bg-bg"
        />

        <Panel position="bottom-right" className="!m-3 flex items-center rounded-md border border-line bg-surface shadow-lg divide-x divide-line overflow-hidden">
          <button
            type="button"
            onClick={() => zoomOut({ duration: 200 })}
            title="Zoom out"
            className="w-8 h-7 flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => zoomIn({ duration: 200 })}
            title="Zoom in"
            className="w-8 h-7 flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => fitView({ padding: 0.18, duration: 300 })}
            title="Fit graph to view"
            className="px-2 h-7 flex items-center gap-1 text-[11px] font-mono text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
          >
            <Maximize2 className="w-3 h-3" />
            <span>Fit</span>
          </button>
        </Panel>
      </ReactFlow>

      {/* Legend bottom-left */}
      <div className="absolute bottom-3 left-3 z-10 p-2.5 rounded-md bg-surface/95 border border-line text-[11px] font-mono space-y-1.5 shadow-xl pointer-events-none">
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-[2px] bg-green-soft border border-green-bright shrink-0" />
          <span className="text-text">Target</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-[2px] bg-surface border border-terracotta shrink-0" />
          <span className="text-text">Hop 1 (Direct)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-[2px] bg-surface border border-ember/70 shrink-0" />
          <span className="text-muted">Hop 2</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-[2px] bg-surface border border-line-strong shrink-0" />
          <span className="text-subtle">Hop 3+ / Tests</span>
        </div>
      </div>

      {/* Zero results overlay */}
      {findings.length === 0 && (
        <div className="absolute top-6 left-1/2 -translate-x-1/2 z-20 flex items-center gap-3 px-4 py-2.5 rounded-md bg-green-soft border border-green/40 shadow-2xl">
          <ShieldCheck className="w-4 h-4 text-green-bright shrink-0" />
          <span className="font-mono text-xs text-text">
            No indexed dependents found for this target.
          </span>
        </div>
      )}
    </div>
  );
};

export const ImpactGraphCanvas: React.FC<ImpactGraphCanvasProps> = props => {
  return (
    <ReactFlowProvider>
      <GraphCanvasInner {...props} />
    </ReactFlowProvider>
  );
};
