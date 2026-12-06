/**
 * Pure graph layout algorithms for DevGraph:
 * - Dependency: Hierarchical Dagre layout with compact isolated sub-grid
 * - Architecture: Balanced 2D wrapping folder clusters with collapsible modules
 * - Network: Deterministic force-directed layout with collision avoidance
 */

import dagre from 'dagre';
import type { Edge, Node } from '@xyflow/react';
import { MarkerType } from '@xyflow/react';
import type { LogicalEdge, LogicalNode, GraphLayoutMode } from './graphFilters';
import { RELATIONSHIP_STYLE_META, UNRESOLVED_EDGE_STYLE } from './graphTheme';

export const GRAPH_NODE_WIDTH = 224;
export const GRAPH_NODE_HEIGHT = 64;
export const CLUSTER_COLLAPSED_WIDTH = 236;
export const CLUSTER_COLLAPSED_HEIGHT = 74;

const GROUP_PAD_X = 20;
const GROUP_HEADER_H = 40;
const GROUP_PAD_BOTTOM = 20;
const GROUP_INTERNAL_GAP_X = 22;
const GROUP_INTERNAL_GAP_Y = 20;
const GROUP_GAP_X = 36;
const GROUP_GAP_Y = 36;
const MAX_CLUSTER_ROW_WIDTH = 1140;

export interface LayoutResult {
  nodes: Node[];
  edges: Edge[];
  absolutePositions: Record<string, { x: number; y: number; width: number; height: number }>;
}

function getNodeSize(node: LogicalNode): { width: number; height: number } {
  if (node.isCollapsedCluster) {
    return { width: CLUSTER_COLLAPSED_WIDTH, height: CLUSTER_COLLAPSED_HEIGHT };
  }
  return { width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT };
}

export function computeEdgeAnchors(
  srcPos: { x: number; y: number; width: number; height: number } | undefined,
  tgtPos: { x: number; y: number; width: number; height: number } | undefined,
  layoutMode: GraphLayoutMode
): { sourceHandle: string; targetHandle: string } {
  if (!srcPos || !tgtPos) {
    return layoutMode === 'dependency'
      ? { sourceHandle: 'bottom-source', targetHandle: 'top-target' }
      : { sourceHandle: 'right-source', targetHandle: 'left-target' };
  }

  const srcCx = srcPos.x + srcPos.width / 2;
  const srcCy = srcPos.y + srcPos.height / 2;
  const tgtCx = tgtPos.x + tgtPos.width / 2;
  const tgtCy = tgtPos.y + tgtPos.height / 2;

  const dx = tgtCx - srcCx;
  const dy = tgtCy - srcCy;

  if (layoutMode === 'dependency') {
    if (Math.abs(dy) >= Math.abs(dx) * 0.55) {
      return dy >= 0
        ? { sourceHandle: 'bottom-source', targetHandle: 'top-target' }
        : { sourceHandle: 'top-source', targetHandle: 'bottom-target' };
    }
    return dx >= 0
      ? { sourceHandle: 'right-source', targetHandle: 'left-target' }
      : { sourceHandle: 'left-source', targetHandle: 'right-target' };
  }

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { sourceHandle: 'right-source', targetHandle: 'left-target' }
      : { sourceHandle: 'left-source', targetHandle: 'right-target' };
  }
  return dy >= 0
    ? { sourceHandle: 'bottom-source', targetHandle: 'top-target' }
    : { sourceHandle: 'top-source', targetHandle: 'bottom-target' };
}

function toFlowNode(
  node: LogicalNode,
  position: { x: number; y: number },
  parentId?: string
): Node {
  const base: Node = {
    id: node.id,
    type: 'fileCard',
    position,
    draggable: true,
    selectable: true,
    data: {
      nodeId: node.id,
      fileName: node.label,
      folderPrefix: node.sublabel,
      fullPath: node.filePath,
      folderKey: node.folderKey,
      kind: node.kind,
      language: node.language,
      inDegree: node.inDegree,
      outDegree: node.outDegree,
      connCount: node.inDegree + node.outDegree,
      symbolsCount: node.symbols.length,
      startLine: node.startLine,
      isCollapsedCluster: Boolean(node.isCollapsedCluster),
      collapsedFilesCount: node.collapsedFilesCount ?? 0,
      isSelected: false,
      isNeighbor: false,
      isDimmed: false,
      isSearchMatch: false,
    },
  };
  if (parentId) {
    base.parentId = parentId;
    base.extent = 'parent';
  }
  return base;
}

function layoutDependency(
  logicalNodes: LogicalNode[],
  logicalEdges: LogicalEdge[]
): {
  nodes: Node[];
  absolutePositions: Record<string, { x: number; y: number; width: number; height: number }>;
} {
  const connectedIds = new Set<string>();
  for (const e of logicalEdges) {
    connectedIds.add(e.source);
    connectedIds.add(e.target);
  }

  const connectedNodes = logicalNodes.filter(n => connectedIds.has(n.id));
  const isolatedNodes = logicalNodes.filter(n => !connectedIds.has(n.id));

  const absPos: Record<string, { x: number; y: number; width: number; height: number }> = {};
  const flowNodes: Node[] = [];

  let dagMaxY = 40;
  let dagMinX = 40;

  if (connectedNodes.length > 0) {
    const g = new dagre.graphlib.Graph();
    g.setGraph({
      rankdir: 'TB',
      align: 'UL',
      nodesep: 34,
      ranksep: 64,
      edgesep: 20,
      marginx: 40,
      marginy: 40,
    });
    g.setDefaultEdgeLabel(() => ({}));

    for (const n of connectedNodes) {
      const sz = getNodeSize(n);
      g.setNode(n.id, { width: sz.width, height: sz.height });
    }
    for (const e of logicalEdges) {
      if (connectedIds.has(e.source) && connectedIds.has(e.target)) {
        g.setEdge(e.source, e.target);
      }
    }

    dagre.layout(g);

    dagMinX = Infinity;
    for (const n of connectedNodes) {
      const pos = g.node(n.id);
      const sz = getNodeSize(n);
      const rx = Math.round(pos.x - sz.width / 2);
      const ry = Math.round(pos.y - sz.height / 2);
      if (rx < dagMinX) dagMinX = rx;
      if (ry + sz.height > dagMaxY) dagMaxY = ry + sz.height;
      absPos[n.id] = { x: rx, y: ry, width: sz.width, height: sz.height };
      flowNodes.push(toFlowNode(n, { x: rx, y: ry }));
    }
    if (!Number.isFinite(dagMinX)) dagMinX = 40;
  }

  // Place isolated nodes in a balanced compact grid below the dependency hierarchy
  if (isolatedNodes.length > 0) {
    const startY = connectedNodes.length > 0 ? dagMaxY + 72 : 40;
    const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(isolatedNodes.length))));
    isolatedNodes.forEach((n, idx) => {
      const sz = getNodeSize(n);
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const rx = dagMinX + col * (GRAPH_NODE_WIDTH + 28);
      const ry = startY + row * (GRAPH_NODE_HEIGHT + 24);
      absPos[n.id] = { x: rx, y: ry, width: sz.width, height: sz.height };
      flowNodes.push(toFlowNode(n, { x: rx, y: ry }));
    });
  }

  return { nodes: flowNodes, absolutePositions: absPos };
}

function layoutArchitecture(
  logicalNodes: LogicalNode[],
  logicalEdges: LogicalEdge[]
): {
  nodes: Node[];
  absolutePositions: Record<string, { x: number; y: number; width: number; height: number }>;
} {
  const flowNodes: Node[] = [];
  const absPos: Record<string, { x: number; y: number; width: number; height: number }> = {};
  const nodeLookup = new Map(logicalNodes.map(n => [n.id, n]));

  // Group non-collapsed nodes by folderKey; keep collapsed cluster nodes standalone
  const collapsedNodes: LogicalNode[] = [];
  const byFolder = new Map<string, LogicalNode[]>();

  for (const n of logicalNodes) {
    if (n.isCollapsedCluster) {
      collapsedNodes.push(n);
    } else {
      const arr = byFolder.get(n.folderKey) || [];
      arr.push(n);
      byFolder.set(n.folderKey, arr);
    }
  }

  // Order folders topologically by outgoing minus incoming inter-folder edge count (entry folders first, tests last)
  const folderScore = new Map<string, number>();
  for (const edge of logicalEdges) {
    const srcFolder = nodeLookup.get(edge.source)?.folderKey;
    const tgtFolder = nodeLookup.get(edge.target)?.folderKey;
    if (srcFolder && tgtFolder && srcFolder !== tgtFolder) {
      folderScore.set(srcFolder, (folderScore.get(srcFolder) || 0) - 1);
      folderScore.set(tgtFolder, (folderScore.get(tgtFolder) || 0) + 1);
    }
  }

  interface ClusterBox {
    folderKey: string;
    isCollapsed: boolean;
    collapsedNode?: LogicalNode;
    items: LogicalNode[];
    width: number;
    height: number;
    cols: number;
  }

  const boxes: ClusterBox[] = [];

  const folderEntries = Array.from(byFolder.entries()).sort(([a], [b]) => {
    if (a === 'tests' && b !== 'tests') return 1;
    if (b === 'tests' && a !== 'tests') return -1;
    const scoreDiff = (folderScore.get(a) || 0) - (folderScore.get(b) || 0);
    if (scoreDiff !== 0) return scoreDiff;
    return a.localeCompare(b);
  });

  for (const [folderKey, items] of folderEntries) {
    const cols = items.length >= 9 ? 3 : items.length >= 2 ? 2 : 1;
    const rows = Math.ceil(items.length / cols);
    const width =
      GROUP_PAD_X * 2 + cols * GRAPH_NODE_WIDTH + Math.max(0, cols - 1) * GROUP_INTERNAL_GAP_X;
    const height =
      GROUP_HEADER_H +
      16 +
      rows * GRAPH_NODE_HEIGHT +
      Math.max(0, rows - 1) * GROUP_INTERNAL_GAP_Y +
      GROUP_PAD_BOTTOM;

    boxes.push({
      folderKey,
      isCollapsed: false,
      items,
      width,
      height,
      cols,
    });
  }

  for (const cn of collapsedNodes) {
    boxes.push({
      folderKey: cn.folderKey,
      isCollapsed: true,
      collapsedNode: cn,
      items: [],
      width: CLUSTER_COLLAPSED_WIDTH,
      height: CLUSTER_COLLAPSED_HEIGHT,
      cols: 1,
    });
  }

  // Wrap cluster boxes in balanced 2D rows
  let curX = 32;
  let curY = 32;
  let rowMaxH = 0;

  for (const box of boxes) {
    if (curX > 32 && curX + box.width > MAX_CLUSTER_ROW_WIDTH) {
      curX = 32;
      curY += rowMaxH + GROUP_GAP_Y;
      rowMaxH = 0;
    }

    if (box.isCollapsed && box.collapsedNode) {
      const n = box.collapsedNode;
      absPos[n.id] = { x: curX, y: curY, width: box.width, height: box.height };
      flowNodes.push(toFlowNode(n, { x: curX, y: curY }));
    } else {
      const groupId = `group-${box.folderKey}`;
      const totalConnections = box.items.reduce(
        (acc, item) => acc + item.inDegree + item.outDegree,
        0
      );

      flowNodes.push({
        id: groupId,
        type: 'swimlaneGroup',
        position: { x: curX, y: curY },
        draggable: false,
        selectable: false,
        style: { width: box.width, height: box.height },
        data: {
          label: box.folderKey,
          fileCount: box.items.length,
          connectionCount: totalConnections,
          width: box.width,
          height: box.height,
          isCollapsed: false,
        },
      });

      box.items.forEach((item, idx) => {
        const col = idx % box.cols;
        const row = Math.floor(idx / box.cols);
        const relX = GROUP_PAD_X + col * (GRAPH_NODE_WIDTH + GROUP_INTERNAL_GAP_X);
        const relY = GROUP_HEADER_H + 16 + row * (GRAPH_NODE_HEIGHT + GROUP_INTERNAL_GAP_Y);

        absPos[item.id] = {
          x: curX + relX,
          y: curY + relY,
          width: GRAPH_NODE_WIDTH,
          height: GRAPH_NODE_HEIGHT,
        };
        flowNodes.push(toFlowNode(item, { x: relX, y: relY }, groupId));
      });
    }

    curX += box.width + GROUP_GAP_X;
    if (box.height > rowMaxH) rowMaxH = box.height;
  }

  return { nodes: flowNodes, absolutePositions: absPos };
}

function layoutNetwork(
  logicalNodes: LogicalNode[],
  logicalEdges: LogicalEdge[]
): {
  nodes: Node[];
  absolutePositions: Record<string, { x: number; y: number; width: number; height: number }>;
} {
  const count = logicalNodes.length;
  if (count === 0) return { nodes: [], absolutePositions: {} };

  // Sort by connectivity descending so central hubs start near center (deterministic)
  const ordered = [...logicalNodes].sort(
    (a, b) => b.inDegree + b.outDegree - (a.inDegree + a.outDegree) || a.id.localeCompare(b.id)
  );

  const posX = new Float64Array(count);
  const posY = new Float64Array(count);
  const idToIdx = new Map<string, number>();

  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const radialScale = Math.max(160, Math.sqrt(count) * 105);

  ordered.forEach((n, i) => {
    idToIdx.set(n.id, i);
    const radius = i === 0 ? 0 : radialScale * Math.sqrt(i / count);
    const angle = i * goldenAngle;
    posX[i] = Math.cos(angle) * radius;
    posY[i] = Math.sin(angle) * radius;
  });

  const edgePairs: Array<[number, number]> = [];
  for (const e of logicalEdges) {
    const s = idToIdx.get(e.source);
    const t = idToIdx.get(e.target);
    if (s !== undefined && t !== undefined && s !== t) {
      edgePairs.push([s, t]);
    }
  }

  // Deterministic spring-force simulation with bounded step & collision separation
  const minDx = GRAPH_NODE_WIDTH + 34;
  const minDy = GRAPH_NODE_HEIGHT + 30;
  const targetEdgeLen = 280;
  const iterations = count > 120 ? 55 : 90;

  for (let iter = 0; iter < iterations; iter++) {
    const dispX = new Float64Array(count);
    const dispY = new Float64Array(count);
    const cooling = 1 - iter / (iterations + 10);

    // Pairwise repulsion (only nearby nodes for O(N^2) safety)
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        let dx = posX[i] - posX[j];
        const dy = posY[i] - posY[j];
        const distSq = dx * dx + dy * dy + 1;
        if (distSq > 900 * 900) continue;
        const dist = Math.sqrt(distSq);
        const rep = (42000 * cooling) / distSq;
        const fx = (dx / dist) * rep;
        const fy = (dy / dist) * rep;
        dispX[i] += fx;
        dispY[i] += fy;
        dispX[j] -= fx;
        dispY[j] -= fy;

        // Hard bounding-box separation impulse
        const absDx = Math.abs(dx);
        const absDy = Math.abs(dy);
        if (absDx < minDx && absDy < minDy) {
          const overlapX = (minDx - absDx) * 0.55;
          const overlapY = (minDy - absDy) * 0.55;
          if (dx === 0 && dy === 0) dx = 1;
          if (overlapX < overlapY) {
            const push = dx >= 0 ? overlapX : -overlapX;
            dispX[i] += push;
            dispX[j] -= push;
          } else {
            const push = dy >= 0 ? overlapY : -overlapY;
            dispY[i] += push;
            dispY[j] -= push;
          }
        }
      }
    }

    // Spring attraction along edges
    for (const [s, t] of edgePairs) {
      const dx = posX[t] - posX[s];
      const dy = posY[t] - posY[s];
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const force = ((dist - targetEdgeLen) * 0.14) * cooling;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      dispX[s] += fx;
      dispY[s] += fy;
      dispX[t] -= fx;
      dispY[t] -= fy;
    }

    // Center gravity
    for (let i = 0; i < count; i++) {
      dispX[i] -= posX[i] * 0.03;
      dispY[i] -= posY[i] * 0.03;

      const maxStep = 48;
      posX[i] += Math.max(-maxStep, Math.min(maxStep, dispX[i]));
      posY[i] += Math.max(-maxStep, Math.min(maxStep, dispY[i]));
    }
  }

  // Final deterministic overlap resolution pass
  for (let pass = 0; pass < 18; pass++) {
    let moved = false;
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const dx = posX[j] - posX[i];
        const dy = posY[j] - posY[i];
        const absDx = Math.abs(dx);
        const absDy = Math.abs(dy);
        if (absDx < minDx && absDy < minDy) {
          moved = true;
          const ox = (minDx - absDx) * 0.52;
          const oy = (minDy - absDy) * 0.52;
          if (ox < oy) {
            const sign = dx >= 0 ? 1 : -1;
            posX[i] -= sign * ox;
            posX[j] += sign * ox;
          } else {
            const sign = dy >= 0 ? 1 : -1;
            posY[i] -= sign * oy;
            posY[j] += sign * oy;
          }
        }
      }
    }
    if (!moved) break;
  }

  // Normalize top-left origin cleanly
  let minX = Infinity;
  let minY = Infinity;
  for (let i = 0; i < count; i++) {
    if (posX[i] < minX) minX = posX[i];
    if (posY[i] < minY) minY = posY[i];
  }

  const flowNodes: Node[] = [];
  const absPos: Record<string, { x: number; y: number; width: number; height: number }> = {};

  ordered.forEach((n, i) => {
    const sz = getNodeSize(n);
    const rx = Math.round(posX[i] - minX + 40);
    const ry = Math.round(posY[i] - minY + 40);
    absPos[n.id] = { x: rx, y: ry, width: sz.width, height: sz.height };
    flowNodes.push(toFlowNode(n, { x: rx, y: ry }));
  });

  return { nodes: flowNodes, absolutePositions: absPos };
}

export function computeGraphLayout(
  logicalNodes: LogicalNode[],
  logicalEdges: LogicalEdge[],
  layoutMode: GraphLayoutMode
): LayoutResult {
  const nodeLookup = new Map(logicalNodes.map(n => [n.id, n]));
  const layoutOut =
    layoutMode === 'architecture'
      ? layoutArchitecture(logicalNodes, logicalEdges)
      : layoutMode === 'network'
      ? layoutNetwork(logicalNodes, logicalEdges)
      : layoutDependency(logicalNodes, logicalEdges);

  const flowEdges: Edge[] = logicalEdges.map(edge => {
    const styleMeta = RELATIONSHIP_STYLE_META[edge.primaryKind] || RELATIONSHIP_STYLE_META.calls;
    const strokeColor = edge.resolved ? styleMeta.stroke : UNRESOLVED_EDGE_STYLE.stroke;
    const anchors = computeEdgeAnchors(
      layoutOut.absolutePositions[edge.source],
      layoutOut.absolutePositions[edge.target],
      layoutMode
    );

    const srcNode = nodeLookup.get(edge.source);
    const tgtNode = nodeLookup.get(edge.target);

    const kindSummary = Object.entries(edge.counts)
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => `${count} ${kind}`)
      .join(', ');

    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: anchors.sourceHandle,
      targetHandle: anchors.targetHandle,
      type: 'labeled',
      animated: false,
      data: {
        primaryKind: edge.primaryKind,
        calls: edge.counts.calls,
        imports: edge.counts.imports,
        inherits: edge.counts.inherits,
        defines: edge.counts.defines,
        contains: edge.counts.contains,
        has_chunk: edge.counts.has_chunk,
        totalCount: edge.totalCount,
        unresolved: edge.unresolvedCount,
        resolved: edge.resolved,
        line: edge.line,
        sourceName: srcNode?.label || edge.source,
        targetName: tgtNode?.label || edge.target,
        summary: kindSummary || `${edge.primaryKind} relationship`,
        isHovered: false,
        isSelected: false,
        isDimmed: false,
      },
      style: {
        stroke: strokeColor,
        strokeWidth: 1.5,
        strokeDasharray: !edge.resolved || styleMeta.dashed ? UNRESOLVED_EDGE_STYLE.dashArray : undefined,
        opacity: 0.42,
        cursor: 'pointer',
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: strokeColor,
        width: 15,
        height: 15,
      },
    };
  });

  return {
    nodes: layoutOut.nodes,
    edges: flowEdges,
    absolutePositions: layoutOut.absolutePositions,
  };
}
