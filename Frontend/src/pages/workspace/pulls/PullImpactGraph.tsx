import { useEffect, useMemo } from 'react';
import {
  Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow,
  ReactFlowProvider, useReactFlow, type Edge, type Node, type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { seedNodeId, type DependencyPath, type ImpactSeed } from '../../../api/pullRequests';
import { CANVAS_PALETTE } from '../graph/graphTheme';

type ImpactKind = ImpactSeed['change'] | 'direct' | 'indirect';
type ImpactFlowNode = Node<{
  name: string; path: string; hint: string; kind: ImpactKind; candidate: boolean; active: boolean;
}, 'pull-impact'>;

const palette: Record<ImpactKind, string> = {
  added: '#6bc98d', modified: '#e8935f', deleted: '#ed7479',
  renamed: '#c5a877', direct: '#86acc6', indirect: '#a1a1a1',
};

function ImpactCard({ data, selected }: NodeProps<ImpactFlowNode>) {
  const color = data.candidate ? '#a1a1a1' : palette[data.kind];
  return (
    <div className={`relative w-[196px] overflow-hidden rounded-md border bg-surface px-2.5 py-2 text-left ${data.active ? '' : 'opacity-45'}`}
      style={{ borderColor: selected ? '#ededed' : color, borderStyle: data.candidate ? 'dashed' : 'solid' }}>
      <Handle type="source" position={Position.Left} isConnectable={false} className="!opacity-0" />
      <Handle type="target" position={Position.Right} isConnectable={false} className="!opacity-0" />
      <p className="truncate text-[11px] font-medium capitalize" style={{ color }}>{data.hint}</p>
      <p className="truncate font-mono text-xs font-semibold" title={data.name}>{data.name}</p>
      <p className="truncate font-mono text-[10px] text-muted" title={data.path}>{data.path}</p>
    </div>
  );
}

const nodeTypes = { 'pull-impact': ImpactCard };
const edgeId = (dependent: string, target: string, relation: string) => JSON.stringify([dependent, target, relation]);

function ImpactCanvas({ seeds, paths, highlight, selected, onSelect }: {
  seeds: ImpactSeed[];
  paths: DependencyPath[];
  highlight?: DependencyPath;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const { fitView, getNode, setCenter, getZoom } = useReactFlow();
  const { nodes, edges } = useMemo(() => {
    const rootBySeed = new Map(seeds.map(seed => [seed.id, seedNodeId(seed)]));
    const records = new Map<string, { depth: number; data: ImpactFlowNode['data'] }>();
    const activeIds = new Set(highlight?.edges.flatMap(edge => [edge.dependent.id, edge.target]));
    const highlights = new Set(highlight?.edges.map(edge => edgeId(edge.dependent.id, edge.target, edge.relationship)));
    for (const seed of seeds) {
      records.set(seedNodeId(seed), {
        depth: 0,
        data: { name: seed.name, path: seed.path, kind: seed.change, candidate: seed.mapping === 'candidate',
          hint: seed.mapping === 'candidate' ? `${seed.change} · candidate` : `${seed.change} ${seed.kind}`,
          active: !highlight || activeIds.has(seedNodeId(seed)) },
      });
    }
    const edges = new Map<string, Edge>();
    for (const path of paths) {
      if (!rootBySeed.has(path.seed_id)) continue;
      path.edges.forEach((step, index) => {
        const dep = step.dependent;
        const depth = index + 1;
        if (!records.has(dep.id) || records.get(dep.id)!.depth > depth) {
          records.set(dep.id, {
            depth,
            data: { name: dep.name, path: dep.path, kind: depth === 1 ? 'direct' : 'indirect',
              hint: depth === 1 ? 'Direct dependent' : `Indirect · ${depth} hops`, candidate: false,
              active: !highlight || activeIds.has(dep.id) },
          });
        }
        const id = edgeId(dep.id, step.target, step.relationship);
        const accent = highlights.has(id);
        const color = accent ? '#9dc7e3' : '#536877';
        edges.set(id, {
          id, source: dep.id, target: step.target, label: step.relationship, type: 'smoothstep',
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 15, height: 15 },
          style: { stroke: color, strokeWidth: accent ? 2.3 : 1.25, opacity: highlight && !accent ? 0.3 : 1 },
          labelStyle: { fill: accent ? '#c0d8e8' : '#a1a1a1', fontSize: 9, fontFamily: 'monospace' },
          labelBgStyle: { fill: '#111111' }, labelBgPadding: [4, 2],
        });
      });
    }
    const columns = new Map<number, string[]>();
    for (const [id, record] of records) {
      const column = columns.get(record.depth) ?? [];
      column.push(id);
      columns.set(record.depth, column);
    }
    const nodes: ImpactFlowNode[] = [];
    for (const [depth, ids] of columns) {
      ids.forEach((id, row) => nodes.push({
        id, type: 'pull-impact', data: records.get(id)!.data, selected: selected === id,
        position: { x: depth * 279, y: (row - (ids.length - 1) / 2) * 86 },
        ariaLabel: records.get(id)!.data.name,
      }));
    }
    return { nodes, edges: [...edges.values()] };
  }, [seeds, paths, highlight, selected]);

  useEffect(() => {
    if (!selected) return;
    const node = getNode(selected);
    if (node) void setCenter(node.position.x + 98, node.position.y + 35, { zoom: Math.max(0.7, getZoom()), duration: 250 });
  }, [selected, getNode, getZoom, setCenter]);

  return (
    <div className="h-[440px] min-w-0 bg-ide" aria-label="Pull request dependency graph">
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} colorMode="dark"
        nodesDraggable={false} nodesConnectable={false} onNodeClick={(_, node) => onSelect(node.id)}
        onPaneClick={() => onSelect('')} minZoom={0.15} maxZoom={1.75} fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}>
        <Background variant={BackgroundVariant.Dots} color={CANVAS_PALETTE.gridDot} gap={20} />
        <Controls showInteractive={false} onFitView={() => void fitView({ padding: 0.2, maxZoom: 1, duration: 250 })} />
      </ReactFlow>
    </div>
  );
}

export function PullImpactGraph(props: Parameters<typeof ImpactCanvas>[0]) {
  return <ReactFlowProvider><ImpactCanvas {...props} /></ReactFlowProvider>;
}
