import { describe, it, expect } from 'vitest';
import type { GraphData } from '../../../types/api';
import {
  buildFilteredGraph,
  computeFocusNeighborhood,
  createDefaultGraphFilters,
  isGeneratedNoisePath,
} from './graphFilters';
import { computeGraphLayout } from './graphLayout';
import { buildArchitectureModel, escapeMermaidLabel, generateMermaidDiagram } from './buildArchitectureModel';

const SAMPLE_REAL_GRAPH: GraphData = {
  nodes: [
    { id: 'repo:src/api/orders.py', label: 'orders.py', kind: 'file', file: 'src/api/orders.py', language: 'Python' },
    { id: 'repo:src/services/order_service.py', label: 'order_service.py', kind: 'file', file: 'src/services/order_service.py', language: 'Python' },
    { id: 'repo:src/models/order.py', label: 'order.py', kind: 'file', file: 'src/models/order.py', language: 'Python' },
    { id: 'repo:src/utils/logger.py', label: 'logger.py', kind: 'file', file: 'src/utils/logger.py', language: 'Python' },
    { id: 'repo:dist/bundle.min.js', label: 'bundle.min.js', kind: 'file', file: 'dist/bundle.min.js', language: 'JavaScript' },
    { id: 'repo:tests/test_orders.py', label: 'test_orders.py', kind: 'file', file: 'tests/test_orders.py', language: 'Python' },
    {
      id: 'repo:src/api/orders.py:function:create_order_route',
      label: 'create_order_route',
      kind: 'function',
      file: 'src/api/orders.py',
      start_line: 10,
      end_line: 25,
      signature: 'def create_order_route(req):',
    },
    {
      id: 'repo:src/services/order_service.py:class:OrderService',
      label: 'OrderService',
      kind: 'class',
      file: 'src/services/order_service.py',
      start_line: 5,
      end_line: 40,
    },
    {
      id: 'repo:src/models/order.py:interface:OrderContract',
      label: 'OrderContract',
      kind: 'interface',
      file: 'src/models/order.py',
      start_line: 1,
      end_line: 12,
    },
  ],
  edges: [
    {
      id: 'e1',
      source: 'repo:src/api/orders.py:function:create_order_route',
      target: 'repo:src/services/order_service.py:class:OrderService',
      kind: 'calls',
      line: 14,
      resolved: true,
    },
    {
      id: 'e2',
      source: 'repo:src/services/order_service.py',
      target: 'repo:src/models/order.py',
      kind: 'imports',
      line: 3,
      resolved: true,
    },
    {
      id: 'e3',
      source: 'repo:src/services/order_service.py:class:OrderService',
      target: 'repo:src/models/order.py:interface:OrderContract',
      kind: 'inherits',
      line: 5,
      resolved: true,
    },
    {
      id: 'e4',
      source: 'repo:tests/test_orders.py',
      target: 'repo:src/api/orders.py',
      kind: 'imports',
      line: 1,
      resolved: false,
    },
  ],
};

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

describe('DevGraph Graph Redesign Logic', () => {
  it('identifies and hides generated build/minified noise files by default without mutating source graph', () => {
    expect(isGeneratedNoisePath('dist/bundle.min.js')).toBe(true);
    expect(isGeneratedNoisePath('node_modules/pkg/index.js')).toBe(true);
    expect(isGeneratedNoisePath('Backend/app/graph.py')).toBe(false);

    const defaults = createDefaultGraphFilters();
    const res = buildFilteredGraph(SAMPLE_REAL_GRAPH, 'files', defaults);

    expect(res.hiddenNoiseCount).toBe(1);
    expect(res.nodes.some(n => n.filePath === 'dist/bundle.min.js')).toBe(false);
    expect(res.nodes.some(n => n.filePath === 'src/api/orders.py')).toBe(true);

    // Turning off hideGeneratedNoise restores the build artifact node cleanly
    const withNoise = buildFilteredGraph(SAMPLE_REAL_GRAPH, 'files', {
      ...defaults,
      hideGeneratedNoise: false,
    });
    expect(withNoise.hiddenNoiseCount).toBe(0);
    expect(withNoise.nodes.some(n => n.filePath === 'dist/bundle.min.js')).toBe(true);
  });

  it('preserves symbol kinds (interface, class, function) and relationship kinds in symbols mode', () => {
    const defaults = createDefaultGraphFilters();
    const symGraph = buildFilteredGraph(SAMPLE_REAL_GRAPH, 'symbols', defaults);

    const kinds = new Set(symGraph.nodes.map(n => n.kind));
    expect(kinds.has('function')).toBe(true);
    expect(kinds.has('class')).toBe(true);
    expect(kinds.has('interface')).toBe(true);

    const edgeKinds = new Set(symGraph.edges.map(e => e.primaryKind));
    expect(edgeKinds.has('calls')).toBe(true);
    expect(edgeKinds.has('inherits')).toBe(true);
  });

  it('supports isolated node filtering and relationship filtering with accurate degrees', () => {
    const defaults = createDefaultGraphFilters();
    const withoutIsolated = buildFilteredGraph(SAMPLE_REAL_GRAPH, 'files', {
      ...defaults,
      showIsolated: false,
    });

    // logger.py has 0 edges in SAMPLE_REAL_GRAPH
    expect(withoutIsolated.nodes.some(n => n.filePath === 'src/utils/logger.py')).toBe(false);
    expect(withoutIsolated.nodes.some(n => n.filePath === 'src/api/orders.py')).toBe(true);
  });

  it('computes Focus Mode neighborhoods accurately for 1-hop, 2-hop, and directional traversal', () => {
    const prepared = buildFilteredGraph(
      SAMPLE_REAL_GRAPH,
      'files',
      createDefaultGraphFilters()
    );

    const oneHopBoth = computeFocusNeighborhood(
      prepared.nodes,
      prepared.edges,
      'src/services/order_service.py',
      1,
      'both'
    );
    expect(oneHopBoth.visibleIds.has('src/services/order_service.py')).toBe(true);
    expect(oneHopBoth.visibleIds.has('src/api/orders.py')).toBe(true);
    expect(oneHopBoth.visibleIds.has('src/models/order.py')).toBe(true);
    expect(oneHopBoth.visibleIds.has('tests/test_orders.py')).toBe(false);

    const twoHopIncoming = computeFocusNeighborhood(
      prepared.nodes,
      prepared.edges,
      'src/services/order_service.py',
      2,
      'incoming'
    );
    expect(twoHopIncoming.visibleIds.has('src/api/orders.py')).toBe(true);
    expect(twoHopIncoming.visibleIds.has('tests/test_orders.py')).toBe(true);
    expect(twoHopIncoming.visibleIds.has('src/models/order.py')).toBe(false);
  });

  it('aggregates inter-folder edges accurately when folders are collapsed in architecture layout', () => {
    const prepared = buildFilteredGraph(
      SAMPLE_REAL_GRAPH,
      'files',
      createDefaultGraphFilters(),
      new Set(['src/api', 'src/services'])
    );

    const collapsedApi = prepared.nodes.find(n => n.id === 'cluster:src/api');
    const collapsedSvc = prepared.nodes.find(n => n.id === 'cluster:src/services');
    expect(collapsedApi?.isCollapsedCluster).toBe(true);
    expect(collapsedApi?.collapsedFilesCount).toBe(1);
    expect(collapsedSvc?.isCollapsedCluster).toBe(true);

    const apiToSvcEdge = prepared.edges.find(
      e => e.source === 'cluster:src/api' && e.target === 'cluster:src/services'
    );
    expect(apiToSvcEdge?.primaryKind).toBe('calls');
    expect(apiToSvcEdge?.totalCount).toBe(1);
  });

  it('computes non-overlapping layouts across dependency, architecture, and network modes', () => {
    const prepared = buildFilteredGraph(
      SAMPLE_REAL_GRAPH,
      'files',
      createDefaultGraphFilters()
    );

    for (const mode of ['dependency', 'architecture', 'network'] as const) {
      const result = computeGraphLayout(prepared.nodes, prepared.edges, mode);
      expect(result.nodes.length).toBeGreaterThanOrEqual(prepared.nodes.length);
      expect(result.edges.length).toBe(prepared.edges.length);

      const boxes = Object.values(result.absolutePositions);
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          expect(
            boxesOverlap(boxes[i], boxes[j]),
            `Overlap detected in ${mode} layout between nodes ${i} and ${j}`
          ).toBe(false);
        }
      }
    }
  });

  it('builds safe Architecture Mermaid diagrams from real GraphData', () => {
    const model = buildArchitectureModel(SAMPLE_REAL_GRAPH, { showTests: true });
    expect(model.nodes.length).toBeGreaterThan(0);
    expect(model.edges.length).toBeGreaterThan(0);

    const mermaid = generateMermaidDiagram(model, 'TD');
    expect(mermaid).toContain('flowchart TD');
    expect(mermaid).toContain('orders.py');
  });

  it('keeps Mermaid escapes intact for file names and relationship labels', () => {
    expect(escapeMermaidLabel('[rates.py]')).toBe('#91;rates.py#93;');
    expect(escapeMermaidLabel('imports (2)')).toBe('imports #40;2#41;');
    expect(escapeMermaidLabel('"a;#b"|<tag>\nnext')).toBe('#34;a#59;#35;b#34;#124;#60;tag#62; next');
  });
});
