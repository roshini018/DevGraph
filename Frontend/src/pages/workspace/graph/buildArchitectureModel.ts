/**
 * buildArchitectureModel.ts
 *
 * Pure, deterministic function that transforms raw GraphData
 * into a high-level architecture model for the Architecture View.
 *
 * No LLM calls. Every node and edge is derived from the input graph data.
 */

import type { GraphData, EdgeKind } from '../../../types/api';

// ─── Public types ─────────────────────────────────────────────────────────────

export interface ArchitectureNode {
  /** Unique id for the node (file path or collapsed-directory key). */
  id: string;
  /** Human-readable role label (first line). */
  role: string;
  /** Second line: [filename] or (N files). */
  subtitle: string;
  /** Cluster this node belongs to. */
  cluster: string;
  /** Whether this is a collapsed directory node. */
  isCollapsed: boolean;
  /** File paths represented by this node. */
  files: string[];
  /** Whether the role was derived from an AI description. */
  isAiGenerated: boolean;
  /** Original AI description if available. */
  aiDescription?: string;
  /** Whether this is an entry point. */
  isEntryPoint: boolean;
}

export interface ArchitectureEdge {
  source: string;
  target: string;
  /** Label like 'imports', 'calls (3)', 'extends', 'unresolved'. */
  label: string;
  /** Dominant edge kind. */
  kind: EdgeKind;
  /** Total count of relationships. */
  count: number;
  /** Whether all underlying edges are resolved. */
  resolved: boolean;
}

export interface ArchitectureCluster {
  id: string;
  label: string;
  /** Nodes in this cluster. */
  nodeIds: string[];
  /** Border color for rendering. */
  borderColor: string;
  /** Depth order (0 = topmost). */
  depth: number;
}

export interface ArchitectureStats {
  components: number;
  files: number;
  hiddenEdges: number;
}

export interface ArchitectureModel {
  clusters: ArchitectureCluster[];
  nodes: ArchitectureNode[];
  edges: ArchitectureEdge[];
  stats: ArchitectureStats;
}

export interface ArchitectureOptions {
  showTests?: boolean;
  showExternalPackages?: boolean;
  showAllEdges?: boolean;
  maxEdges?: number;
  maxComponents?: number;
  maxFilesPerDirectory?: number;
  maxClusters?: number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const DEFAULT_OPTIONS: Required<ArchitectureOptions> = {
  showTests: false,
  showExternalPackages: false,
  showAllEdges: false,
  maxEdges: 45,
  maxComponents: 25,
  maxFilesPerDirectory: 6,
  maxClusters: 6,
};

/** Entry point file basenames. */
const ENTRY_POINT_BASENAMES = new Set([
  'app.tsx', 'app.jsx', 'app.ts', 'app.js',
  'main.tsx', 'main.jsx', 'main.ts', 'main.js',
  'main.py', '__main__.py',
  'index.tsx', 'index.jsx', 'index.ts', 'index.js',
  'index.py',
]);

/** Config file patterns to exclude. */
const CONFIG_PATTERNS = [
  /eslint/i, /prettier/i, /vite\.config/i, /tailwind\.config/i,
  /tsconfig/i, /jest\.config/i, /vitest\.config/i, /webpack/i,
  /babel/i, /postcss/i, /\.env/i, /dockerfile/i,
  /package\.json$/i, /package-lock\.json$/i, /yarn\.lock$/i,
  /pnpm-lock/i,
];

/** Asset file extensions. */
const ASSET_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp',
  '.woff', '.woff2', '.ttf', '.eot',
  '.mp3', '.mp4', '.wav', '.ogg',
  '.css', '.scss', '.less',
]);

/** Lock file basenames. */
const LOCK_FILES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml',
  'poetry.lock', 'pipfile.lock', 'gemfile.lock',
  'requirements.txt',
]);

/** Known category mappings for cluster names. */
const CATEGORY_MAPPINGS: Record<string, string> = {
  pages: 'Pages and routes',
  routes: 'Pages and routes',
  views: 'Pages and routes',
  components: 'Components',
  api: 'API and services',
  client: 'API and services',
  services: 'API and services',
  endpoints: 'Backend API',
  controllers: 'Backend API',
  routers: 'Backend API',
  models: 'Models and types',
  schemas: 'Models and types',
  types: 'Models and types',
  utils: 'Utilities',
  lib: 'Utilities',
  helpers: 'Utilities',
  parser: 'Code analysis',
  parsing: 'Code analysis',
  chunker: 'Code analysis',
  analysis: 'Code analysis',
  graph: 'Data stores',
  db: 'Data stores',
  store: 'Data stores',
  stores: 'Data stores',
  tests: 'Tests',
  test: 'Tests',
  __tests__: 'Tests',
  spec: 'Tests',
};

/** Cluster border colors. */
const CLUSTER_COLORS: Record<string, string> = {
  'Pages and routes': '#7FA3BD',     // slate
  'Components': '#7FA3BD',           // slate
  'API and services': '#E8935F',     // ember
  'Backend API': '#E8935F',          // ember
  'Models and types': '#E8935F',     // ember
  'Code analysis': '#2EC866',        // green
  'Data stores': '#C46B4A',          // terracotta
  'Tests': '#8B8B8B',               // gray
  'Utilities': '#8B8B8B',           // gray
  'Other': '#8B8B8B',               // gray
};

// ─── Helper functions ─────────────────────────────────────────────────────────

/**
 * Humanize a filename: split camelCase / snake_case, drop extension and common suffixes.
 * Example: ConnectPage.tsx -> 'Connect page'
 */
export function humanizeFileName(fileName: string): string {
  // Strip extension
  let name = fileName.replace(/\.\w+$/, '');
  // Drop common suffixes
  name = name.replace(/(Page|View|Service|Controller|Router|Handler|Middleware|Provider|Context|Hook|Utils|Helper|Model|Schema|Component)$/i, '');
  if (!name) name = fileName.replace(/\.\w+$/, '');
  // Split camelCase
  name = name.replace(/([a-z])([A-Z])/g, '$1 $2');
  // Split snake_case / kebab-case
  name = name.replace(/[_-]+/g, ' ');
  // Capitalize first letter, lowercase rest
  name = name.trim();
  if (!name) return fileName;
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

/**
 * Humanize a directory name for collapsed nodes.
 * Example: 'src/components/ui' -> 'UI components'
 */
function humanizeDirectoryName(dirPath: string): string {
  const parts = dirPath.split('/').filter(p => p && p !== 'src' && p !== 'app' && p !== 'lib');
  if (parts.length === 0) return 'Root';
  const last = parts[parts.length - 1];
  // Title case
  const name = last.charAt(0).toUpperCase() + last.slice(1);
  // If it's a known term add context
  if (last.toLowerCase() === 'ui') return 'UI components';
  if (last.toLowerCase() === 'api') return 'API layer';
  return name;
}

/**
 * Get the directory key (first 2 segments after source root) from a file path.
 */
function getDirectoryKey(filePath: string): string {
  const parts = filePath.split('/');
  // Skip common source roots
  let start = 0;
  if (['src', 'app', 'lib', 'packages'].includes(parts[0])) {
    start = 1;
  }
  // Take up to 2 segments
  const relevantParts = parts.slice(start, start + 2);
  // If we're pointing at the file itself (no subdirectory), use 'root'
  if (relevantParts.length <= 1) {
    // Check if the single part is a file (has extension)
    if (relevantParts[0] && relevantParts[0].includes('.')) {
      return start > 0 ? parts[0] : 'root';
    }
  }
  // Join the relevant directory parts
  const dirPath = relevantParts.filter(p => !p.includes('.')).join('/');
  return dirPath || (start > 0 ? parts[0] : 'root');
}

/**
 * Determine the cluster name from a directory key.
 */
function getClusterName(dirKey: string): string {
  const parts = dirKey.split('/');
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (CATEGORY_MAPPINGS[lower]) return CATEGORY_MAPPINGS[lower];
  }
  // Fallback: Title Case the directory name
  const last = parts[parts.length - 1] || parts[0] || 'Other';
  return last.charAt(0).toUpperCase() + last.slice(1);
}

/**
 * Check if a file path is a test file.
 */
function isTestFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.includes('/test') ||
    lower.includes('/__tests__/') ||
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.includes('_test.') ||
    lower.startsWith('test/') ||
    lower.startsWith('tests/')
  );
}

/**
 * Check if a file path is a config file.
 */
function isConfigFile(filePath: string): boolean {
  const basename = filePath.split('/').pop() || '';
  return CONFIG_PATTERNS.some(p => p.test(basename));
}

/**
 * Check if a file path is an asset file.
 */
function isAssetFile(filePath: string): boolean {
  const ext = '.' + (filePath.split('.').pop() || '').toLowerCase();
  return ASSET_EXTENSIONS.has(ext);
}

/**
 * Check if a file path is a lock file.
 */
function isLockFile(filePath: string): boolean {
  const basename = (filePath.split('/').pop() || '').toLowerCase();
  return LOCK_FILES.has(basename);
}

/**
 * Check if a file is an entry point.
 */
function isEntryPoint(filePath: string): boolean {
  const basename = (filePath.split('/').pop() || '').toLowerCase();
  return ENTRY_POINT_BASENAMES.has(basename);
}

/**
 * Check if a file is from node_modules or external package.
 */
function isExternal(filePath: string): boolean {
  return filePath.includes('node_modules') || filePath.startsWith('external:');
}

/**
 * Strip the repo prefix from node IDs (e.g., 'roshini018/craftconnect:src/main.tsx' -> 'src/main.tsx').
 */
function stripRepoPrefix(id: string): string {
  const colonIdx = id.indexOf(':');
  if (colonIdx >= 0) return id.slice(colonIdx + 1);
  return id;
}

/**
 * Escape a label for safe Mermaid rendering.
 * Encode Mermaid syntax characters without re-escaping the generated entities.
 */
export function escapeMermaidLabel(label: string): string {
  return label.replace(/[\r\n]+/g, ' ')
    .replace(/["'[\](){}<>&;|#%\\-]/g, char => `#${char.charCodeAt(0)};`);
}

// ─── Main function ────────────────────────────────────────────────────────────

export function buildArchitectureModel(
  graph: GraphData,
  options?: ArchitectureOptions
): ArchitectureModel {
  const opts: Required<ArchitectureOptions> = { ...DEFAULT_OPTIONS, ...options };

  // Step 1: Extract all unique file paths from graph data
  const fileSet = new Map<string, {
    path: string;
    inDegree: number;
    outDegree: number;
    description?: string;
  }>();

  for (const node of graph.nodes) {
    const file = stripRepoPrefix(node.file || node.label || node.id);
    if (!file) continue;

    // For file-kind nodes, use directly
    if (node.kind === 'file') {
      if (!fileSet.has(file)) {
        fileSet.set(file, {
          path: file,
          inDegree: node.metrics?.in_degree || 0,
          outDegree: node.metrics?.out_degree || 0,
          description: node.description,
        });
      }
    } else if (node.file) {
      // For symbol nodes, record the file
      const f = stripRepoPrefix(node.file);
      if (!fileSet.has(f)) {
        fileSet.set(f, { path: f, inDegree: 0, outDegree: 0 });
      }
    }
  }

  // Step 2: Build file-to-file edges from symbol-level edges
  const nodeIdToFile = new Map<string, string>();
  for (const node of graph.nodes) {
    const id = node.id;
    const file = stripRepoPrefix(node.file || node.label || node.id);
    if (file) nodeIdToFile.set(id, file);
    if (node.label) nodeIdToFile.set(node.label, file);
  }

  interface FileEdgeAgg {
    source: string;
    target: string;
    counts: Record<EdgeKind, number>;
    hasUnresolved: boolean;
  }

  const fileEdgeMap = new Map<string, FileEdgeAgg>();

  for (const edge of graph.edges) {
    const srcFile = nodeIdToFile.get(edge.source) || stripRepoPrefix(edge.source);
    const tgtFile = nodeIdToFile.get(edge.target) || stripRepoPrefix(edge.target);
    if (!srcFile || !tgtFile || srcFile === tgtFile) continue;
    // Skip DEFINES edges — they don't represent inter-file dependencies
    if (edge.kind === 'defines') continue;

    const key = `${srcFile}->${tgtFile}`;
    let agg = fileEdgeMap.get(key);
    if (!agg) {
      agg = {
        source: srcFile,
        target: tgtFile,
        counts: { calls: 0, imports: 0, inherits: 0, defines: 0, contains: 0, has_chunk: 0 },
        hasUnresolved: false,
      };
      fileEdgeMap.set(key, agg);
    }

    const kind: EdgeKind = (['calls', 'imports', 'inherits', 'defines'].includes(edge.kind))
      ? edge.kind as EdgeKind
      : 'calls';
    agg.counts[kind] += (edge.count || 1);
    if (!edge.resolved) agg.hasUnresolved = true;
  }

  // Update degrees from file edges
  for (const agg of fileEdgeMap.values()) {
    const srcEntry = fileSet.get(agg.source);
    if (srcEntry) srcEntry.outDegree++;
    const tgtEntry = fileSet.get(agg.target);
    if (tgtEntry) tgtEntry.inDegree++;
  }

  // Step 3: Filter files
  const allFiles = Array.from(fileSet.values());
  const filteredFiles = allFiles.filter(f => {
    // Always keep entry points
    if (isEntryPoint(f.path)) return true;
    // Exclude externals unless toggled
    if (isExternal(f.path) && !opts.showExternalPackages) return false;
    // Exclude node_modules
    if (f.path.includes('node_modules')) return false;
    // Exclude config files
    if (isConfigFile(f.path)) return false;
    // Exclude assets
    if (isAssetFile(f.path)) return false;
    // Exclude lock files
    if (isLockFile(f.path)) return false;
    // Exclude tests unless toggled
    if (isTestFile(f.path) && !opts.showTests) return false;
    return true;
  });

  const totalFilteredFiles = filteredFiles.length;

  // Step 4: Select components (top N by degree + entry points)
  // For very small repos (<=15 files), show every file
  const isSmallRepo = filteredFiles.length <= 15;

  // Sort by total degree (in + out)
  const sortedFiles = [...filteredFiles].sort(
    (a, b) => (b.inDegree + b.outDegree) - (a.inDegree + a.outDegree)
  );

  // Select entry points + top N
  const selectedSet = new Set<string>();
  const entryPoints: string[] = [];

  for (const f of filteredFiles) {
    if (isEntryPoint(f.path)) {
      selectedSet.add(f.path);
      entryPoints.push(f.path);
    }
  }

  if (isSmallRepo) {
    for (const f of filteredFiles) {
      selectedSet.add(f.path);
    }
  } else {
    for (const f of sortedFiles) {
      if (selectedSet.size >= opts.maxComponents) break;
      selectedSet.add(f.path);
    }
  }

  // Step 5: Group by directory and collapse
  const dirGroups = new Map<string, string[]>();
  for (const path of selectedSet) {
    const dirKey = getDirectoryKey(path);
    let group = dirGroups.get(dirKey);
    if (!group) {
      group = [];
      dirGroups.set(dirKey, group);
    }
    group.push(path);
  }

  // Also count ALL filtered files per directory (not just selected)
  const dirAllFiles = new Map<string, string[]>();
  for (const f of filteredFiles) {
    const dirKey = getDirectoryKey(f.path);
    let group = dirAllFiles.get(dirKey);
    if (!group) {
      group = [];
      dirAllFiles.set(dirKey, group);
    }
    group.push(f.path);
  }

  // Build architecture nodes
  const archNodes: ArchitectureNode[] = [];
  const fileToNodeId = new Map<string, string>(); // Maps file path -> arch node id

  for (const [dirKey, selectedFiles] of dirGroups.entries()) {
    const allFilesInDir = dirAllFiles.get(dirKey) || selectedFiles;

    if (!isSmallRepo && allFilesInDir.length > opts.maxFilesPerDirectory) {
      // Collapse into one node
      const collapsedId = `collapsed:${dirKey}`;
      const humanName = humanizeDirectoryName(dirKey);
      const totalCount = allFilesInDir.length;

      archNodes.push({
        id: collapsedId,
        role: humanName,
        subtitle: `(${totalCount} files)`,
        cluster: getClusterName(dirKey),
        isCollapsed: true,
        files: allFilesInDir,
        isAiGenerated: false,
        isEntryPoint: false,
      });

      for (const f of allFilesInDir) {
        fileToNodeId.set(f, collapsedId);
      }
    } else {
      // Individual nodes
      for (const filePath of selectedFiles) {
        const basename = filePath.split('/').pop() || filePath;
        const fileInfo = fileSet.get(filePath);
        const hasAiDesc = Boolean(fileInfo?.description);

        archNodes.push({
          id: filePath,
          role: hasAiDesc ? fileInfo!.description! : humanizeFileName(basename),
          subtitle: `[${basename}]`,
          cluster: getClusterName(dirKey),
          isCollapsed: false,
          files: [filePath],
          isAiGenerated: hasAiDesc,
          aiDescription: fileInfo?.description,
          isEntryPoint: isEntryPoint(filePath),
        });

        fileToNodeId.set(filePath, filePath);
      }
    }
  }

  // Step 6: Build aggregated architecture edges
  const archEdgeMap = new Map<string, {
    source: string;
    target: string;
    counts: Record<EdgeKind, number>;
    hasUnresolved: boolean;
  }>();

  for (const agg of fileEdgeMap.values()) {
    const srcNode = fileToNodeId.get(agg.source);
    const tgtNode = fileToNodeId.get(agg.target);
    if (!srcNode || !tgtNode || srcNode === tgtNode) continue;

    const key = `${srcNode}->${tgtNode}`;
    let existing = archEdgeMap.get(key);
    if (!existing) {
      existing = {
        source: srcNode,
        target: tgtNode,
        counts: { calls: 0, imports: 0, inherits: 0, defines: 0, contains: 0, has_chunk: 0 },
        hasUnresolved: false,
      };
      archEdgeMap.set(key, existing);
    }

    existing.counts.calls += agg.counts.calls;
    existing.counts.imports += agg.counts.imports;
    existing.counts.inherits += agg.counts.inherits;
    if (agg.hasUnresolved) existing.hasUnresolved = true;
  }

  // Step 7: Transitive reduction
  // Remove edge A->C if path A->B->C exists with the same dominant kind
  const allArchEdges = Array.from(archEdgeMap.values());

  // Build adjacency for quick lookup
  const adjMap = new Map<string, Set<string>>();
  for (const e of allArchEdges) {
    let set = adjMap.get(e.source);
    if (!set) {
      set = new Set();
      adjMap.set(e.source, set);
    }
    set.add(e.target);
  }

  const transitiveEdgesToRemove = new Set<string>();
  for (const e of allArchEdges) {
    // Check if there's any B such that A->B and B->C both exist
    const neighbors = adjMap.get(e.source);
    if (!neighbors) continue;
    for (const mid of neighbors) {
      if (mid === e.target) continue;
      const midNeighbors = adjMap.get(mid);
      if (midNeighbors && midNeighbors.has(e.target)) {
        transitiveEdgesToRemove.add(`${e.source}->${e.target}`);
        break;
      }
    }
  }

  // Filter and create architecture edges
  let archEdges: ArchitectureEdge[] = [];
  let totalHiddenEdges = 0;

  for (const agg of allArchEdges) {
    const key = `${agg.source}->${agg.target}`;
    if (transitiveEdgesToRemove.has(key)) {
      totalHiddenEdges++;
      continue;
    }

    // Determine dominant kind
    const { calls, imports, inherits } = agg.counts;
    let dominantKind: EdgeKind = 'imports';
    let maxCount = imports;
    if (calls > maxCount) {
      dominantKind = 'calls';
      maxCount = calls;
    }
    if (inherits > maxCount) {
      dominantKind = 'inherits';
    }

    // Build label
    let label: string;
    if (agg.hasUnresolved && calls === 0 && imports === 0 && inherits === 0) {
      label = 'unresolved';
    } else {
      const kindLabel = dominantKind === 'imports' ? 'imports'
        : dominantKind === 'calls' ? 'calls'
        : 'extends';
      const totalCount = calls + imports + inherits;
      label = totalCount > 1 ? `${kindLabel} (${totalCount})` : kindLabel;
    }

    archEdges.push({
      source: agg.source,
      target: agg.target,
      label,
      kind: dominantKind,
      count: calls + imports + inherits,
      resolved: !agg.hasUnresolved,
    });
  }

  // Step 8: Cap edges unless showAllEdges
  if (!opts.showAllEdges && archEdges.length > opts.maxEdges) {
    // Sort by count descending to keep the most important edges
    archEdges.sort((a, b) => b.count - a.count);
    totalHiddenEdges += archEdges.length - opts.maxEdges;
    archEdges = archEdges.slice(0, opts.maxEdges);
  }

  // Step 9: Build clusters
  const clusterMap = new Map<string, string[]>();
  for (const node of archNodes) {
    let list = clusterMap.get(node.cluster);
    if (!list) {
      list = [];
      clusterMap.set(node.cluster, list);
    }
    list.push(node.id);
  }

  // Cap at maxClusters by merging smallest into 'Other'
  if (clusterMap.size > opts.maxClusters) {
    const sorted = Array.from(clusterMap.entries())
      .sort((a, b) => b[1].length - a[1].length);
    const keep = sorted.slice(0, opts.maxClusters - 1);
    const merge = sorted.slice(opts.maxClusters - 1);

    const otherNodes: string[] = [];
    for (const [, nodes] of merge) {
      otherNodes.push(...nodes);
    }

    clusterMap.clear();
    for (const [name, nodes] of keep) {
      clusterMap.set(name, nodes);
    }
    if (otherNodes.length > 0) {
      clusterMap.set('Other', otherNodes);
    }

    // Update node clusters
    for (const node of archNodes) {
      if (!clusterMap.has(node.cluster)) {
        node.cluster = 'Other';
      }
    }
  }

  // Compute cluster depths based on dependency flow
  // Clusters that depend on others are deeper
  const clusterDepths = computeClusterDepths(clusterMap, archEdges, archNodes);

  const clusters: ArchitectureCluster[] = Array.from(clusterMap.entries())
    .map(([name, nodeIds]) => ({
      id: `cluster-${name.toLowerCase().replace(/\s+/g, '-')}`,
      label: name,
      nodeIds,
      borderColor: CLUSTER_COLORS[name] || '#8B8B8B',
      depth: clusterDepths.get(name) || 0,
    }))
    .sort((a, b) => a.depth - b.depth);

  return {
    clusters,
    nodes: archNodes,
    edges: archEdges,
    stats: {
      components: archNodes.length,
      files: totalFilteredFiles,
      hiddenEdges: totalHiddenEdges,
    },
  };
}

/**
 * Compute topological depth for each cluster.
 * Entry-point clusters come first (depth 0).
 */
function computeClusterDepths(
  clusterMap: Map<string, string[]>,
  edges: ArchitectureEdge[],
  nodes: ArchitectureNode[]
): Map<string, number> {
  const nodeToCluster = new Map<string, string>();
  for (const node of nodes) {
    nodeToCluster.set(node.id, node.cluster);
  }

  // Build cluster-level adjacency
  const clusterAdj = new Map<string, Set<string>>();
  for (const clusterName of clusterMap.keys()) {
    clusterAdj.set(clusterName, new Set());
  }

  for (const edge of edges) {
    const srcCluster = nodeToCluster.get(edge.source);
    const tgtCluster = nodeToCluster.get(edge.target);
    if (srcCluster && tgtCluster && srcCluster !== tgtCluster) {
      clusterAdj.get(srcCluster)?.add(tgtCluster);
    }
  }

  // Find clusters with entry points
  const entryCluster = new Set<string>();
  for (const node of nodes) {
    if (node.isEntryPoint) {
      entryCluster.add(node.cluster);
    }
  }

  // BFS from entry clusters
  const depths = new Map<string, number>();
  const queue: string[] = [];

  // Start from entry point clusters at depth 0
  for (const c of entryCluster) {
    depths.set(c, 0);
    queue.push(c);
  }

  // Any cluster not reached starts at a default depth
  while (queue.length > 0) {
    const current = queue.shift()!;
    const currentDepth = depths.get(current)!;
    const neighbors = clusterAdj.get(current);
    if (!neighbors) continue;

    for (const neighbor of neighbors) {
      if (!depths.has(neighbor)) {
        depths.set(neighbor, currentDepth + 1);
        queue.push(neighbor);
      }
    }
  }

  // Assign remaining clusters
  let maxDepth = 0;
  for (const d of depths.values()) {
    if (d > maxDepth) maxDepth = d;
  }
  for (const clusterName of clusterMap.keys()) {
    if (!depths.has(clusterName)) {
      depths.set(clusterName, maxDepth + 1);
    }
  }

  return depths;
}

/**
 * Generate a Mermaid flowchart string from the architecture model.
 * All labels are escaped to prevent Mermaid injection.
 */
export function generateMermaidDiagram(
  model: ArchitectureModel,
  direction: 'TD' | 'LR' = 'TD'
): string {
  const lines: string[] = [];
  lines.push(`flowchart ${direction}`);
  lines.push('');

  // Build node id mapping (stable, short ids)
  const nodeIdMap = new Map<string, string>();
  model.nodes.forEach((node, idx) => {
    nodeIdMap.set(node.id, `n${idx}`);
  });

  // Subgraphs for clusters
  for (const cluster of model.clusters) {
    const clusterIdSafe = cluster.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const clusterLabel = escapeMermaidLabel(cluster.label);
    lines.push(`  subgraph ${clusterIdSafe}["${clusterLabel}"]`);

    for (const nodeId of cluster.nodeIds) {
      const node = model.nodes.find(n => n.id === nodeId);
      if (!node) continue;
      const mId = nodeIdMap.get(node.id) || node.id;
      const roleEsc = escapeMermaidLabel(node.role);
      const subEsc = escapeMermaidLabel(node.subtitle);
      const label = `${roleEsc}<br/>${subEsc}`;
      lines.push(`    ${mId}["${label}"]`);
    }

    lines.push('  end');
    lines.push('');
  }

  // Edges
  for (const edge of model.edges) {
    const srcId = nodeIdMap.get(edge.source);
    const tgtId = nodeIdMap.get(edge.target);
    if (!srcId || !tgtId) continue;

    const labelEsc = escapeMermaidLabel(edge.label);
    if (edge.resolved) {
      lines.push(`  ${srcId} -->|"${labelEsc}"| ${tgtId}`);
    } else {
      lines.push(`  ${srcId} -.->|"${labelEsc}"| ${tgtId}`);
    }
  }

  return lines.join('\n');
}
