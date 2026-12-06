/**
 * Pure graph data preparation, noise filtering, folder grouping,
 * folder collapse aggregation, and Focus Mode neighborhood traversal.
 */

import type { EdgeKind, GraphData, GraphEdge, GraphNode, SymbolKind } from '../../../types/api';

export type GraphViewMode = 'files' | 'symbols' | 'architecture';
export type GraphLayoutMode = 'dependency' | 'architecture' | 'network';
export type FocusDirection = 'both' | 'incoming' | 'outgoing';

export interface GraphFilterState {
  hideGeneratedNoise: boolean;
  hideTests: boolean;
  showIsolated: boolean;
  enabledEdgeKinds: Record<EdgeKind, boolean>;
  showUnresolved: boolean;
  enabledNodeKinds: Set<SymbolKind>;
  /** null means all visible non-noise files are enabled; a Set restricts to explicit files. */
  selectedFilePaths: Set<string> | null;
}

export const ALL_EDGE_KINDS: EdgeKind[] = [
  'calls',
  'imports',
  'inherits',
  'defines',
  'contains',
  'has_chunk',
];

export const ALL_NODE_KINDS: SymbolKind[] = [
  'file',
  'class',
  'function',
  'method',
  'interface',
  'import',
  'module',
  'variable',
];

export function createDefaultGraphFilters(): GraphFilterState {
  return {
    hideGeneratedNoise: true,
    hideTests: false,
    showIsolated: true,
    enabledEdgeKinds: {
      calls: true,
      imports: true,
      inherits: true,
      defines: true,
      contains: false,
      has_chunk: false,
    },
    showUnresolved: true,
    enabledNodeKinds: new Set<SymbolKind>(ALL_NODE_KINDS),
    selectedFilePaths: null,
  };
}

export interface LogicalSymbolSummary {
  name: string;
  kind: SymbolKind;
  line?: number;
}

export interface LogicalNode {
  id: string;
  label: string;
  sublabel?: string;
  kind: SymbolKind;
  filePath: string;
  folderKey: string;
  startLine?: number;
  endLine?: number;
  signature?: string;
  docstring?: string;
  language?: string;
  description?: string;
  inDegree: number;
  outDegree: number;
  symbols: LogicalSymbolSummary[];
  /** True when representing a collapsed folder cluster in Architecture layout. */
  isCollapsedCluster?: boolean;
  collapsedFilesCount?: number;
  collapsedNodeIds?: string[];
}

export interface LogicalEdge {
  id: string;
  source: string;
  target: string;
  primaryKind: EdgeKind;
  counts: Record<EdgeKind, number>;
  totalCount: number;
  unresolvedCount: number;
  resolved: boolean;
  line: number;
}

export interface FolderTreeItem {
  id: string;
  name: string;
  path: string;
}

export interface PreparedGraphResult {
  allFiles: Array<{
    path: string;
    name: string;
    folderKey: string;
    isNoise: boolean;
    isTest: boolean;
    language?: string;
    symbols: LogicalSymbolSummary[];
    description?: string;
  }>;
  folderStructure: Record<string, FolderTreeItem[]>;
  hiddenNoiseCount: number;
  hiddenTestsCount: number;
  availableNodeKinds: Array<{ kind: SymbolKind; count: number }>;
  availableEdgeKinds: Array<{ kind: EdgeKind; count: number }>;
  nodes: LogicalNode[];
  edges: LogicalEdge[];
}

const NOISE_DIR_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.vite',
  '.output',
  'out',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  '.mypy_cache',
  '.pytest_cache',
  '.turbo',
  'target',
  'vendor',
]);

const NOISE_BASENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'poetry.lock',
  'pipfile.lock',
  'cargo.lock',
  'composer.lock',
  'vite-env.d.ts',
]);

const NOISE_EXTENSIONS = [
  '.min.js',
  '.min.mjs',
  '.min.cjs',
  '.min.css',
  '.bundle.js',
  '.chunk.js',
  '.js.map',
  '.css.map',
  '.map',
  '.pyc',
  '.pyo',
];

export function isGeneratedNoisePath(filePath: string): boolean {
  if (!filePath) return false;
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const segments = normalized.split('/').filter(Boolean);
  if (segments.some(seg => NOISE_DIR_SEGMENTS.has(seg))) {
    return true;
  }
  const base = segments[segments.length - 1] || normalized;
  if (NOISE_BASENAMES.has(base)) return true;
  if (NOISE_EXTENSIONS.some(ext => base.endsWith(ext))) return true;
  if (base.startsWith('.eslintcache') || base.endsWith('.tsbuildinfo')) return true;
  return false;
}

export function isTestFilePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const segments = normalized.split('/').filter(Boolean);
  if (segments.some(seg => seg === 'tests' || seg === 'test' || seg === '__tests__')) {
    return true;
  }
  const base = segments[segments.length - 1] || normalized;
  return (
    base.includes('.test.') ||
    base.includes('.spec.') ||
    base.startsWith('test_') ||
    base.endsWith('_test.py') ||
    base.endsWith('_test.ts') ||
    base.endsWith('_test.js')
  );
}

export function stripRepoPrefix(id: string): string {
  const idx = id.indexOf(':');
  return idx >= 0 ? id.slice(idx + 1) : id;
}

export function getFolderKey(filePath: string): string {
  if (!filePath) return 'root';
  const clean = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (isTestFilePath(clean)) return 'tests';

  const parts = clean.split('/').filter(Boolean);
  if (parts.length <= 1) return 'root';

  const dirs = parts.slice(0, -1);
  // Collapse standard wrapper roots (Backend/app/routes -> app/routes, src/pages/workspace -> src/pages)
  const first = dirs[0].toLowerCase();
  if (['backend', 'frontend', 'src', 'app', 'lib', 'packages'].includes(first) && dirs.length >= 2) {
    return `${dirs[0]}/${dirs[1]}`;
  }
  return dirs.slice(0, 2).join('/');
}

export function formatDisplayPath(fullPath: string): { fileName: string; folderPrefix: string } {
  const clean = fullPath.replace(/\\/g, '/');
  const parts = clean.split('/').filter(Boolean);
  const baseName = parts[parts.length - 1] || clean;

  const genericEntryNames = new Set([
    'index.ts',
    'index.tsx',
    'index.js',
    'index.jsx',
    'index.py',
    '__init__.py',
    'page.tsx',
    'page.ts',
    'page.jsx',
    'page.js',
    'route.ts',
    'route.js',
    'layout.tsx',
  ]);

  if (genericEntryNames.has(baseName.toLowerCase()) && parts.length > 1) {
    const parent = parts[parts.length - 2];
    const prefix = parts.slice(0, -2).join('/');
    return {
      fileName: `${parent}/${baseName}`,
      folderPrefix: prefix ? `${prefix}/` : '',
    };
  }

  const prefix = parts.slice(0, -1).join('/');
  return {
    fileName: baseName,
    folderPrefix: prefix ? `${prefix}/` : '',
  };
}

function emptyCounts(): Record<EdgeKind, number> {
  return {
    calls: 0,
    imports: 0,
    inherits: 0,
    defines: 0,
    contains: 0,
    has_chunk: 0,
  };
}

function pickDominantKind(counts: Record<EdgeKind, number>): EdgeKind {
  const priority: EdgeKind[] = ['calls', 'imports', 'inherits', 'defines', 'contains', 'has_chunk'];
  let best: EdgeKind = 'calls';
  let maxVal = -1;
  for (const kind of priority) {
    const val = counts[kind] || 0;
    if (val > maxVal && val > 0) {
      maxVal = val;
      best = kind;
    }
  }
  return best;
}

export function computeFocusNeighborhood(
  nodes: LogicalNode[],
  edges: LogicalEdge[],
  focusNodeId: string,
  depth: 1 | 2 = 1,
  direction: FocusDirection = 'both'
): { visibleIds: Set<string>; distances: Map<string, number> } {
  const nodeExists = nodes.some(n => n.id === focusNodeId);
  const visibleIds = new Set<string>();
  const distances = new Map<string, number>();

  if (!nodeExists) {
    return { visibleIds, distances };
  }

  const queue: Array<{ id: string; dist: number }> = [{ id: focusNodeId, dist: 0 }];
  visibleIds.add(focusNodeId);
  distances.set(focusNodeId, 0);

  while (queue.length > 0) {
    const { id, dist } = queue.shift()!;
    if (dist >= depth) continue;

    for (const edge of edges) {
      const nextIds: string[] = [];
      if ((direction === 'both' || direction === 'outgoing') && edge.source === id) {
        nextIds.push(edge.target);
      }
      if ((direction === 'both' || direction === 'incoming') && edge.target === id) {
        nextIds.push(edge.source);
      }
      for (const nextId of nextIds) {
        if (!visibleIds.has(nextId)) {
          visibleIds.add(nextId);
          distances.set(nextId, dist + 1);
          queue.push({ id: nextId, dist: dist + 1 });
        }
      }
    }
  }

  return { visibleIds, distances };
}

/**
 * Derive normalized graph nodes & edges for the requested mode and filters.
 * Pure deterministic function suitable for memoization and unit tests.
 */
export function buildFilteredGraph(
  rawGraph: GraphData,
  mode: 'files' | 'symbols',
  filters: GraphFilterState,
  collapsedFolders?: Set<string>
): PreparedGraphResult {
  // 1. Collect all unique files and map symbols to files
  const fileMap = new Map<
    string,
    {
      path: string;
      name: string;
      folderKey: string;
      isNoise: boolean;
      isTest: boolean;
      language?: string;
      symbols: LogicalSymbolSummary[];
      description?: string;
    }
  >();

  const nodeIdToFile = new Map<string, string>();
  const symbolNodesRaw: GraphNode[] = [];

  for (const node of rawGraph.nodes) {
    const filePath = node.kind === 'file'
      ? (node.file || stripRepoPrefix(node.id) || node.label)
      : (node.file || '');

    if (filePath) {
      nodeIdToFile.set(node.id, filePath);
      if (node.kind === 'file') {
        nodeIdToFile.set(filePath, filePath);
        if (node.label) nodeIdToFile.set(node.label, filePath);
      }

      let entry = fileMap.get(filePath);
      if (!entry) {
        entry = {
          path: filePath,
          name: filePath.split('/').pop() || filePath,
          folderKey: getFolderKey(filePath),
          isNoise: isGeneratedNoisePath(filePath),
          isTest: isTestFilePath(filePath),
          language: node.language,
          symbols: [],
          description: node.kind === 'file' ? (node.docstring || node.description) : undefined,
        };
        fileMap.set(filePath, entry);
      } else {
        if (!entry.language && node.language) entry.language = node.language;
        if (node.kind === 'file' && !entry.description) {
          entry.description = node.docstring || node.description;
        }
      }

      if (node.kind !== 'file') {
        if (!entry.symbols.some(s => s.name === node.label && s.kind === node.kind)) {
          entry.symbols.push({
            name: node.label,
            kind: node.kind,
            line: node.start_line,
          });
        }
        symbolNodesRaw.push(node);
      }
    } else if (node.kind !== 'file') {
      symbolNodesRaw.push(node);
    }
  }

  const allFiles = Array.from(fileMap.values());
  const hiddenNoiseCount = filters.hideGeneratedNoise
    ? allFiles.filter(f => f.isNoise).length
    : 0;
  const hiddenTestsCount = filters.hideTests
    ? allFiles.filter(f => !f.isNoise && f.isTest).length
    : 0;

  // Files surviving global noise/test toggles (shown in sidebar tree)
  const sidebarFiles = allFiles.filter(f => {
    if (filters.hideGeneratedNoise && f.isNoise) return false;
    if (filters.hideTests && f.isTest) return false;
    return true;
  });

  const folderStructure: Record<string, FolderTreeItem[]> = {};
  for (const f of sidebarFiles) {
    if (!folderStructure[f.folderKey]) folderStructure[f.folderKey] = [];
    const { fileName } = formatDisplayPath(f.path);
    folderStructure[f.folderKey].push({
      id: f.path,
      name: fileName,
      path: f.path,
    });
  }

  const visibleFileSet = new Set(
    sidebarFiles
      .filter(f => filters.selectedFilePaths === null || filters.selectedFilePaths.has(f.path))
      .map(f => f.path)
  );

  // 2. Build raw logical nodes and edges for current mode before edge/isolated/collapse filtering
  let baseNodes: LogicalNode[];
  let baseEdges: LogicalEdge[];

  const filePathSet = new Set(allFiles.map(f => f.path));
  const resolveRefToFile = (ref: string): string | null => {
    if (!ref) return null;
    if (filePathSet.has(ref)) return ref;
    const direct = nodeIdToFile.get(ref);
    if (direct && filePathSet.has(direct)) return direct;
    const stripped = stripRepoPrefix(ref);
    if (filePathSet.has(stripped)) return stripped;
    if (ref.includes(':')) {
      const parts = ref.split(':');
      if (parts.length >= 2 && filePathSet.has(parts[1])) {
        return parts[1];
      }
    }
    return null;
  };

  if (mode === 'files') {
    baseNodes = sidebarFiles
      .filter(f => visibleFileSet.has(f.path))
      .map(f => {
        const { fileName, folderPrefix } = formatDisplayPath(f.path);
        return {
          id: f.path,
          label: fileName,
          sublabel: folderPrefix,
          kind: 'file',
          filePath: f.path,
          folderKey: f.folderKey,
          language: f.language,
          description: f.description,
          inDegree: 0,
          outDegree: 0,
          symbols: f.symbols,
        };
      });

    const edgeMap = new Map<string, LogicalEdge>();
    rawGraph.edges.forEach((edge: GraphEdge) => {
      const srcFile = resolveRefToFile(edge.source);
      const tgtFile = resolveRefToFile(edge.target);
      if (!srcFile || !tgtFile || srcFile === tgtFile) return;
      if (!visibleFileSet.has(srcFile) || !visibleFileSet.has(tgtFile)) return;
      // File-level view skips intra/structural DEFINES/HAS_CHUNK/CONTAINS noise unless explicit,
      // actually keep edge kinds faithful so filters reflect real edge records:
      const key = `${srcFile}->${tgtFile}`;
      let agg = edgeMap.get(key);
      if (!agg) {
        agg = {
          id: `e:${key}`,
          source: srcFile,
          target: tgtFile,
          primaryKind: edge.kind,
          counts: emptyCounts(),
          totalCount: 0,
          unresolvedCount: 0,
          resolved: true,
          line: edge.line || 0,
        };
        edgeMap.set(key, agg);
      }
      agg.counts[edge.kind] = (agg.counts[edge.kind] || 0) + (edge.count || 1);
      agg.totalCount += edge.count || 1;
      if (!edge.resolved) {
        agg.unresolvedCount += 1;
        agg.resolved = false;
      }
      if (!agg.line && edge.line) agg.line = edge.line;
      agg.primaryKind = pickDominantKind(agg.counts);
    });
    baseEdges = Array.from(edgeMap.values());
  } else {
    // Symbols mode: display actual symbol nodes (Class, Function, Method, Interface, Import)
    // and fall back to File nodes for files that only exist at file level or if enabled.
    const nodeById = new Map<string, LogicalNode>();
    const symbolSourceList = symbolNodesRaw.length > 0 ? symbolNodesRaw : rawGraph.nodes;

    for (const n of symbolSourceList) {
      const filePath = n.kind === 'file'
        ? (n.file || stripRepoPrefix(n.id) || n.label)
        : (n.file || '');
      if (filePath && !visibleFileSet.has(filePath)) continue;

      const folderKey = getFolderKey(filePath);
      const { fileName } = formatDisplayPath(filePath);
      nodeById.set(n.id, {
        id: n.id,
        label: n.label,
        sublabel: filePath ? `${fileName}${n.start_line ? `:${n.start_line}` : ''}` : undefined,
        kind: n.kind,
        filePath,
        folderKey,
        startLine: n.start_line,
        endLine: n.end_line,
        signature: n.signature,
        docstring: n.docstring,
        language: n.language,
        description: n.docstring || n.signature || n.description,
        inDegree: 0,
        outDegree: 0,
        symbols: [],
      });
    }

    // If raw edges link to File nodes in symbol view (e.g. IMPORTS / DEFINES), include those referenced File nodes
    for (const n of rawGraph.nodes) {
      if (n.kind === 'file' && !nodeById.has(n.id)) {
        const filePath = n.file || stripRepoPrefix(n.id) || n.label;
        if (!visibleFileSet.has(filePath)) continue;
        const refsFile = rawGraph.edges.some(
          e => (e.source === n.id || e.target === n.id) && e.kind !== 'has_chunk' && e.kind !== 'contains'
        );
        if (refsFile || symbolNodesRaw.length === 0) {
          const { fileName, folderPrefix } = formatDisplayPath(filePath);
          nodeById.set(n.id, {
            id: n.id,
            label: fileName,
            sublabel: folderPrefix,
            kind: 'file',
            filePath,
            folderKey: getFolderKey(filePath),
            language: n.language,
            description: n.description,
            inDegree: 0,
            outDegree: 0,
            symbols: fileMap.get(filePath)?.symbols || [],
          });
        }
      }
    }

    baseNodes = Array.from(nodeById.values());

    // Build alias lookup so edges using short labels/ids also resolve cleanly if needed
    const edgeMap = new Map<string, LogicalEdge>();
    for (const edge of rawGraph.edges) {
      if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) continue;
      if (edge.source === edge.target) continue;
      const key = `${edge.source}->${edge.target}`;
      let agg = edgeMap.get(key);
      if (!agg) {
        agg = {
          id: `e:${key}`,
          source: edge.source,
          target: edge.target,
          primaryKind: edge.kind,
          counts: emptyCounts(),
          totalCount: 0,
          unresolvedCount: 0,
          resolved: true,
          line: edge.line || 0,
        };
        edgeMap.set(key, agg);
      }
      agg.counts[edge.kind] = (agg.counts[edge.kind] || 0) + (edge.count || 1);
      agg.totalCount += edge.count || 1;
      if (!edge.resolved) {
        agg.unresolvedCount += 1;
        agg.resolved = false;
      }
      if (!agg.line && edge.line) agg.line = edge.line;
      agg.primaryKind = pickDominantKind(agg.counts);
    }
    baseEdges = Array.from(edgeMap.values());
  }

  // Track available kinds before type filtering so UI shows accurate filter pills
  const nodeKindCounts = new Map<SymbolKind, number>();
  for (const n of baseNodes) {
    nodeKindCounts.set(n.kind, (nodeKindCounts.get(n.kind) || 0) + 1);
  }
  const availableNodeKinds = Array.from(nodeKindCounts.entries()).map(([kind, count]) => ({
    kind,
    count,
  }));

  const edgeKindCounts = new Map<EdgeKind, number>();
  for (const e of baseEdges) {
    for (const kind of ALL_EDGE_KINDS) {
      if ((e.counts[kind] || 0) > 0) {
        edgeKindCounts.set(kind, (edgeKindCounts.get(kind) || 0) + e.counts[kind]);
      }
    }
  }
  const availableEdgeKinds = Array.from(edgeKindCounts.entries()).map(([kind, count]) => ({
    kind,
    count,
  }));

  // 3. Apply node-kind filter
  let filteredNodes = baseNodes.filter(n => filters.enabledNodeKinds.has(n.kind));
  const allowedNodeSet = new Set(filteredNodes.map(n => n.id));

  // 4. Apply relationship-kind & unresolved filters
  let filteredEdges: LogicalEdge[] = [];
  for (const edge of baseEdges) {
    if (!allowedNodeSet.has(edge.source) || !allowedNodeSet.has(edge.target)) continue;
    if (!filters.showUnresolved && !edge.resolved) continue;

    const activeCounts = emptyCounts();
    let total = 0;
    for (const kind of ALL_EDGE_KINDS) {
      if (filters.enabledEdgeKinds[kind] && edge.counts[kind] > 0) {
        activeCounts[kind] = edge.counts[kind];
        total += edge.counts[kind];
      }
    }
    if (total === 0) continue;

    filteredEdges.push({
      ...edge,
      counts: activeCounts,
      totalCount: total,
      primaryKind: pickDominantKind(activeCounts),
    });
  }

  // 5. Collapse folders cleanly if any folder keys are collapsed
  if (collapsedFolders && collapsedFolders.size > 0) {
    const nodeToCollapsedId = new Map<string, string>();
    const clusterNodes = new Map<string, LogicalNode>();
    const expandedNodes: LogicalNode[] = [];

    for (const n of filteredNodes) {
      if (collapsedFolders.has(n.folderKey)) {
        const cId = `cluster:${n.folderKey}`;
        nodeToCollapsedId.set(n.id, cId);
        const existing = clusterNodes.get(cId);
        if (!existing) {
          clusterNodes.set(cId, {
            id: cId,
            label: n.folderKey,
            sublabel: '1 item',
            kind: 'module',
            filePath: n.folderKey,
            folderKey: n.folderKey,
            description: `Collapsed module group (${n.folderKey})`,
            inDegree: 0,
            outDegree: 0,
            symbols: [...n.symbols],
            isCollapsedCluster: true,
            collapsedFilesCount: 1,
            collapsedNodeIds: [n.id],
          });
        } else {
          existing.collapsedFilesCount = (existing.collapsedFilesCount || 0) + 1;
          existing.collapsedNodeIds = [...(existing.collapsedNodeIds || []), n.id];
          existing.sublabel = `${existing.collapsedFilesCount} items`;
          for (const sym of n.symbols) {
            if (!existing.symbols.some(s => s.name === sym.name)) {
              existing.symbols.push(sym);
            }
          }
        }
      } else {
        expandedNodes.push(n);
      }
    }

    filteredNodes = [...expandedNodes, ...Array.from(clusterNodes.values())];

    const mergedEdgeMap = new Map<string, LogicalEdge>();
    for (const edge of filteredEdges) {
      const mappedSrc = nodeToCollapsedId.get(edge.source) || edge.source;
      const mappedTgt = nodeToCollapsedId.get(edge.target) || edge.target;
      if (mappedSrc === mappedTgt) continue;

      const key = `${mappedSrc}->${mappedTgt}`;
      let agg = mergedEdgeMap.get(key);
      if (!agg) {
        agg = {
          id: `e:${key}`,
          source: mappedSrc,
          target: mappedTgt,
          primaryKind: edge.primaryKind,
          counts: emptyCounts(),
          totalCount: 0,
          unresolvedCount: 0,
          resolved: true,
          line: edge.line,
        };
        mergedEdgeMap.set(key, agg);
      }
      for (const kind of ALL_EDGE_KINDS) {
        agg.counts[kind] += edge.counts[kind] || 0;
      }
      agg.totalCount += edge.totalCount;
      agg.unresolvedCount += edge.unresolvedCount;
      if (!edge.resolved) agg.resolved = false;
      agg.primaryKind = pickDominantKind(agg.counts);
    }
    filteredEdges = Array.from(mergedEdgeMap.values());
  }

  // 6. Compute degrees & apply showIsolated filter
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  const connectedSet = new Set<string>();
  for (const edge of filteredEdges) {
    connectedSet.add(edge.source);
    connectedSet.add(edge.target);
    outDeg.set(edge.source, (outDeg.get(edge.source) || 0) + edge.totalCount);
    inDeg.set(edge.target, (inDeg.get(edge.target) || 0) + edge.totalCount);
  }

  if (!filters.showIsolated) {
    filteredNodes = filteredNodes.filter(n => connectedSet.has(n.id));
  }

  filteredNodes = filteredNodes.map(n => ({
    ...n,
    inDegree: inDeg.get(n.id) || 0,
    outDegree: outDeg.get(n.id) || 0,
  }));

  return {
    allFiles,
    folderStructure,
    hiddenNoiseCount,
    hiddenTestsCount,
    availableNodeKinds,
    availableEdgeKinds,
    nodes: filteredNodes,
    edges: filteredEdges,
  };
}
