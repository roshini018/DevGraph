/**
 * ArchitectureView.tsx
 *
 * Renders the architecture-level diagram using Mermaid.
 * Implements:
 * - Mermaid rendering with dark theme from design tokens
 * - Toolbar: zoom, fit, direction, toggles, export
 * - Click handling via event delegation on rendered SVG
 * - Stats line, legend, loading/empty/error states
 */

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import mermaid from 'mermaid';
import {
  ZoomIn,
  ZoomOut,
  Maximize2,
  ArrowDown,
  ArrowRight,
  Download,
  Copy,
  Check,
  ToggleLeft,
  ToggleRight,
  Network,
} from 'lucide-react';
import type { GraphData } from '../../../types/api';
import { Button } from '../../../components/ui/Button';
import { Skeleton } from '../../../components/ui/Skeleton';
import { ErrorState } from '../../../components/ui/ErrorState';
import {
  buildArchitectureModel,
  generateMermaidDiagram,
  type ArchitectureModel,
  type ArchitectureNode,
} from './buildArchitectureModel';
import {
  GraphDetailsDrawer,
  type SelectedGraphItem,
} from './GraphDetailsDrawer';

// ─── Theme & Mermaid config ──────────────────────────────────────────────────

const MERMAID_THEME = {
  // From design tokens (no purple, no light surfaces)
  primaryColor: '#171717',
  primaryBorderColor: '#3D3D3D',
  primaryTextColor: '#EDEDED',
  secondaryColor: '#111111',
  secondaryBorderColor: '#262626',
  secondaryTextColor: '#A1A1A1',
  tertiaryColor: '#0D0D0D',
  lineColor: '#3D3D3D',
  textColor: '#EDEDED',
  mainBkg: '#171717',
  nodeBorder: '#3D3D3D',
  clusterBkg: '#111111',
  clusterBorder: '#262626',
  edgeLabelBackground: '#0A0A0A',
  fontSize: '13px',
  fontFamily: '"Geist Sans Variable", "Geist Sans", Inter, sans-serif',
};

const CLUSTER_BORDER_COLORS: Record<string, string> = {
  'Pages and routes': '#7FA3BD',
  'Components': '#7FA3BD',
  'API and services': '#E8935F',
  'Backend API': '#E8935F',
  'Models and types': '#E8935F',
  'Code analysis': '#2EC866',
  'Data stores': '#C46B4A',
  'Tests': '#8B8B8B',
  'Utilities': '#8B8B8B',
  'Other': '#8B8B8B',
};

function initMermaid() {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    themeVariables: MERMAID_THEME,
    flowchart: {
      useMaxWidth: false,
      htmlLabels: true,
      curve: 'basis',
      padding: 16,
      nodeSpacing: 60,
      rankSpacing: 80,
    },
  });
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface ArchitectureViewProps {
  graphData: GraphData;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSwitchToFileGraph: (filterDirectory?: string) => void;
  repoDisplayName: string;
}

function buildArchItemDetail(archNode: ArchitectureNode, archModel: ArchitectureModel): SelectedGraphItem {
  const incoming = archModel.edges
    .filter(e => e.target === archNode.id)
    .map(e => {
      const srcNode = archModel.nodes.find(n => n.id === e.source);
      return {
        nodeId: e.source,
        label: srcNode?.role || e.source.split('/').pop() || e.source,
        file: e.source,
        kind: e.kind,
        resolved: e.resolved,
      };
    });

  const outgoing = archModel.edges
    .filter(e => e.source === archNode.id)
    .map(e => {
      const tgtNode = archModel.nodes.find(n => n.id === e.target);
      return {
        nodeId: e.target,
        label: tgtNode?.role || e.target.split('/').pop() || e.target,
        file: e.target,
        kind: e.kind,
        resolved: e.resolved,
      };
    });

  return {
    id: archNode.id,
    name: archNode.role,
    path: archNode.isCollapsed
      ? archNode.files.join(', ')
      : archNode.files[0] || archNode.id,
    type: 'file',
    summary: archNode.aiDescription
      ? archNode.aiDescription
      : `${archNode.role} — ${archNode.subtitle}`,
    symbols: [],
    incoming,
    outgoing,
  };
}

export const ArchitectureView: React.FC<ArchitectureViewProps> = ({
  graphData,
  loading,
  error,
  onRetry,
  onSwitchToFileGraph,
  repoDisplayName,
}) => {
  // State
  const [direction, setDirection] = useState<'TD' | 'LR'>('TD');
  const [showTests, setShowTests] = useState(false);
  const [showExternal, setShowExternal] = useState(false);
  const [showAllEdges, setShowAllEdges] = useState(false);
  const [selectedNode, setSelectedNode] = useState<ArchitectureNode | null>(null);
  const [selectedItemDetail, setSelectedItemDetail] = useState<SelectedGraphItem | null>(null);
  const [copied, setCopied] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  // Refs
  const containerRef = useRef<HTMLDivElement>(null);
  const svgContainerRef = useRef<HTMLDivElement>(null);

  // Pan/zoom state
  const [scale, setScale] = useState(1);
  const [translate, setTranslate] = useState({ x: 0, y: 0 });
  const isDragging = useRef(false);
  const lastMouse = useRef({ x: 0, y: 0 });

  // Build architecture model
  const model = useMemo<ArchitectureModel | null>(() => {
    if (!graphData || (graphData.nodes.length === 0 && graphData.edges.length === 0)) {
      return null;
    }
    return buildArchitectureModel(graphData, {
      showTests,
      showExternalPackages: showExternal,
      showAllEdges,
    });
  }, [graphData, showTests, showExternal, showAllEdges]);

  // Generate mermaid diagram string
  const mermaidCode = useMemo(() => {
    if (!model) return '';
    return generateMermaidDiagram(model, direction);
  }, [model, direction]);

  // Apply dark theme styling to the rendered SVG
  const applySvgStyling = useCallback((container: HTMLDivElement, archModel: ArchitectureModel) => {
    const svg = container.querySelector('svg');
    if (!svg) return;

    // Style the SVG background
    svg.style.backgroundColor = 'transparent';

    // Style subgraph clusters
    const clusters = svg.querySelectorAll('.cluster');
    clusters.forEach((cluster) => {
      const rect = cluster.querySelector('rect');
      const label = cluster.querySelector('.nodeLabel, text');
      if (rect) {
        rect.setAttribute('fill', '#111111');
        rect.setAttribute('stroke-width', '1');

        // Try to match the cluster to our model to get the right border color
        const labelText = label?.textContent || '';
        const matchedCluster = archModel.clusters.find(c =>
          c.label.toLowerCase().includes(labelText.toLowerCase()) ||
          labelText.toLowerCase().includes(c.label.toLowerCase())
        );
        const borderColor = matchedCluster?.borderColor ||
          CLUSTER_BORDER_COLORS[labelText] || '#3D3D3D';
        rect.setAttribute('stroke', borderColor);
        rect.setAttribute('rx', '8');
        rect.setAttribute('ry', '8');
      }
      if (label) {
        if (label instanceof HTMLElement) {
          label.style.color = '#A1A1A1';
          label.style.fontWeight = '600';
          label.style.fontSize = '11px';
        } else {
          label.setAttribute('fill', '#A1A1A1');
        }
      }
    });

    // Style nodes
    const nodes = svg.querySelectorAll('.node');
    nodes.forEach((node) => {
      const rect = node.querySelector('rect');
      const labels = node.querySelectorAll('.nodeLabel, text');
      if (rect) {
        rect.setAttribute('fill', '#171717');
        rect.setAttribute('stroke', '#3D3D3D');
        rect.setAttribute('stroke-width', '1');
        rect.setAttribute('rx', '6');
        rect.setAttribute('ry', '6');
      }
      labels.forEach(label => {
        if (label instanceof HTMLElement) {
          label.style.color = '#EDEDED';
          label.style.fontSize = '12px';
        } else {
          label.setAttribute('fill', '#EDEDED');
        }
      });

      // Make nodes interactive
      (node as HTMLElement).style.cursor = 'pointer';
    });

    // Style edges
    const edges = svg.querySelectorAll('.edge-thickness-normal, .edge');
    edges.forEach((edge) => {
      const path = edge.querySelector('path');
      if (path) {
        const currentStroke = path.getAttribute('stroke') || '#3D3D3D';
        if (!currentStroke || currentStroke === '#333') {
          path.setAttribute('stroke', '#3D3D3D');
        }
        path.setAttribute('stroke-width', '1.5');
      }
    });

    // Style edge labels
    const edgeLabels = svg.querySelectorAll('.edgeLabel');
    edgeLabels.forEach((label) => {
      const rect = label.querySelector('rect');
      const text = label.querySelector('.edgeLabel span, text');
      if (rect) {
        rect.setAttribute('fill', '#0A0A0A');
        rect.setAttribute('stroke', 'none');
        rect.setAttribute('rx', '3');
        rect.setAttribute('ry', '3');
      }
      if (text) {
        if (text instanceof HTMLElement) {
          text.style.color = '#737373';
          text.style.fontSize = '10px';
          text.style.fontFamily = '"Geist Mono Variable", monospace';
        } else {
          text.setAttribute('fill', '#737373');
        }
      }
    });

    // Style markers (arrowheads)
    const markers = svg.querySelectorAll('marker');
    markers.forEach((marker) => {
      const path = marker.querySelector('path');
      if (path) {
        path.setAttribute('fill', '#3D3D3D');
      }
    });
  }, []);

  // Fit diagram to container
  const fitToView = useCallback(() => {
    if (!svgContainerRef.current || !containerRef.current) return;
    const svg = svgContainerRef.current.querySelector('svg');
    if (!svg) return;

    const containerRect = containerRef.current.getBoundingClientRect();
    const { width, height } = svg.viewBox.baseVal;
    if (!width || !height || !containerRect.width || !containerRect.height) return;

    const scaleX = (containerRect.width - 80) / width;
    const scaleY = (containerRect.height - 80) / height;
    const newScale = Math.max(0.15, Math.min(scaleX, scaleY, 1.4));

    const offsetX = (containerRect.width - width * newScale) / 2;
    const offsetY = (containerRect.height - height * newScale) / 2;

    setScale(newScale);
    setTranslate({ x: offsetX, y: offsetY });
  }, []);

  // Render mermaid diagram
  useEffect(() => {
    if (!mermaidCode || !svgContainerRef.current || !model) return;

    initMermaid();
    let cancelled = false;

    const renderDiagram = async () => {
      try {
        const uniqueId = `arch-${Date.now()}`;
        const { svg } = await mermaid.render(uniqueId, mermaidCode);
        if (!cancelled && svgContainerRef.current) {
          setRenderError(null);
          svgContainerRef.current.innerHTML = svg;
          applySvgStyling(svgContainerRef.current, model);
          fitToView();
        }
      } catch (err) {
        console.error('Mermaid render error:', err);
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : 'Failed to render diagram');
        }
      }
    };

    renderDiagram();
    return () => {
      cancelled = true;
    };
  }, [mermaidCode, model, applySvgStyling, fitToView]);

  // Zoom handlers
  const handleZoomIn = () => setScale(s => Math.min(s * 1.2, 3));
  const handleZoomOut = () => setScale(s => Math.max(s / 1.2, 0.1));

  // Wheel zoom
  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    setScale(s => Math.max(0.1, Math.min(3, s * delta)));
  }, []);

  // Pan handlers
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    isDragging.current = true;
    lastMouse.current = { x: e.clientX, y: e.clientY };
  }, []);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!isDragging.current) return;
    const dx = e.clientX - lastMouse.current.x;
    const dy = e.clientY - lastMouse.current.y;
    lastMouse.current = { x: e.clientX, y: e.clientY };
    setTranslate(t => ({ x: t.x + dx, y: t.y + dy }));
  }, []);

  const handleMouseUp = useCallback(() => {
    isDragging.current = false;
  }, []);

  // Click handler via event delegation on SVG
  const handleSvgClick = useCallback((e: React.MouseEvent) => {
    if (!model) return;

    // Find the closest .node element
    const target = e.target as HTMLElement;
    const nodeEl = target.closest('.node') as HTMLElement | null;
    if (!nodeEl) {
      setSelectedNode(null);
      setSelectedItemDetail(null);
      return;
    }

    // Get the node id from the element
    const nodeId = nodeEl.getAttribute('id') || '';
    // Match to our architecture model node by index (n0, n1, ...)
    const match = nodeId.match(/n(\d+)/);
    if (!match) return;

    const idx = parseInt(match[1], 10);
    if (idx >= model.nodes.length) return;

    const archNode = model.nodes[idx];
    setSelectedNode(archNode);
    setSelectedItemDetail(buildArchItemDetail(archNode, model));
  }, [model]);

  // Export SVG
  const handleExportSvg = useCallback(() => {
    if (!svgContainerRef.current) return;
    const svg = svgContainerRef.current.querySelector('svg');
    if (!svg) return;

    const svgData = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([svgData], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${repoDisplayName}-architecture.svg`;
    a.click();
    URL.revokeObjectURL(url);
  }, [repoDisplayName]);

  // Export PNG
  const handleExportPng = useCallback(() => {
    if (!svgContainerRef.current) return;
    const svg = svgContainerRef.current.querySelector('svg');
    if (!svg) return;

    const svgData = new XMLSerializer().serializeToString(svg);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    img.onload = () => {
      canvas.width = img.width * 2;
      canvas.height = img.height * 2;
      ctx.scale(2, 2);
      ctx.fillStyle = '#0A0A0A';
      ctx.fillRect(0, 0, img.width, img.height);
      ctx.drawImage(img, 0, 0);
      const pngUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = pngUrl;
      a.download = `${repoDisplayName}-architecture.png`;
      a.click();
    };
    img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgData)));
  }, [repoDisplayName]);

  // Copy Mermaid code
  const handleCopyMermaid = useCallback(() => {
    navigator.clipboard.writeText(mermaidCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, [mermaidCode]);

  // Toggle direction
  const handleToggleDirection = () => {
    setDirection(d => d === 'TD' ? 'LR' : 'TD');
  };

  // Drawer node selection
  const handleDrawerSelectNode = useCallback((nodeId: string) => {
    if (!model) return;
    const archNode = model.nodes.find(n =>
      n.id === nodeId || n.files.includes(nodeId)
    );
    if (archNode) {
      setSelectedNode(archNode);
      setSelectedItemDetail(buildArchItemDetail(archNode, model));
    }
  }, [model]);

  // Handle expand collapsed node
  const handleExpandNode = useCallback(() => {
    if (!selectedNode?.isCollapsed) return;
    // Get the directory from the collapsed node id
    const dirPath = selectedNode.id.replace('collapsed:', '');
    onSwitchToFileGraph(dirPath);
  }, [selectedNode, onSwitchToFileGraph]);

  // ─── Render ─────────────────────────────────────────────────────────────────

  const hasData = model && model.nodes.length > 0;

  return (
    <div
      ref={containerRef}
      className="flex-1 flex flex-col h-full bg-bg overflow-hidden select-none relative font-sans"
    >
      {/* Toolbar */}
      <div className="h-10 px-3 bg-surface border-b border-line flex items-center justify-between shrink-0 z-20 gap-2">
        {/* Left: Toggles */}
        <div className="flex items-center gap-2">
          <ToggleButton
            label="Tests"
            active={showTests}
            onClick={() => setShowTests(!showTests)}
          />
          <ToggleButton
            label="External"
            active={showExternal}
            onClick={() => setShowExternal(!showExternal)}
          />
          <ToggleButton
            label="All edges"
            active={showAllEdges}
            onClick={() => setShowAllEdges(!showAllEdges)}
          />

          <div className="h-4 w-px bg-line mx-1" />

          <button
            onClick={handleToggleDirection}
            title={direction === 'TD' ? 'Top to bottom' : 'Left to right'}
            className="flex items-center gap-1 px-2 py-1 rounded bg-raised border border-line text-muted hover:text-text hover:bg-surface text-[11px] font-mono transition-colors"
          >
            {direction === 'TD' ? <ArrowDown className="w-3 h-3" /> : <ArrowRight className="w-3 h-3" />}
            <span>{direction === 'TD' ? 'Top-down' : 'Left-right'}</span>
          </button>
        </div>

        {/* Right: Actions */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleExportSvg}
            title="Export SVG"
            className="flex items-center gap-1 px-2 py-1 rounded bg-raised border border-line text-muted hover:text-text hover:bg-surface text-[10px] font-mono transition-colors"
          >
            <Download className="w-3 h-3" />
            <span>SVG</span>
          </button>
          <button
            onClick={handleExportPng}
            title="Export PNG"
            className="flex items-center gap-1 px-2 py-1 rounded bg-raised border border-line text-muted hover:text-text hover:bg-surface text-[10px] font-mono transition-colors"
          >
            <Download className="w-3 h-3" />
            <span>PNG</span>
          </button>
          <button
            onClick={handleCopyMermaid}
            title="Copy Mermaid code"
            className="flex items-center gap-1 px-2 py-1 rounded bg-raised border border-line text-muted hover:text-text hover:bg-surface text-[10px] font-mono transition-colors"
          >
            {copied ? <Check className="w-3 h-3 text-green-bright" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied!' : 'Mermaid'}</span>
          </button>
        </div>
      </div>

      {/* Main body */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Canvas area */}
        <main className="flex-1 h-full w-full relative overflow-hidden bg-bg">
          {/* Loading */}
          {loading && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-bg/90 backdrop-blur-sm">
              <Skeleton className="h-64 w-[480px] rounded-2xl" />
              <div className="text-xs font-mono text-subtle animate-pulse">
                Building architecture diagram…
              </div>
            </div>
          )}

          {/* Error */}
          {(error || renderError) && !loading && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-bg">
              <ErrorState
                title="Architecture view failed"
                whatHappened={error || renderError || 'Unknown error'}
                onRetry={onRetry}
              />
            </div>
          )}

          {/* Empty state */}
          {!loading && !error && !renderError && !hasData && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-5 bg-bg text-center px-6">
              <div className="w-16 h-16 rounded-2xl bg-raised border border-line flex items-center justify-center">
                <Network className="w-8 h-8 text-subtle" />
              </div>
              <div className="space-y-2 max-w-md">
                <h3 className="text-base font-semibold text-text">No relationships found</h3>
                <p className="text-sm text-subtle leading-relaxed">
                  The repository has been indexed but no file relationships were detected.
                  Try switching to the file-level graph view.
                </p>
              </div>
              <Button variant="white" size="sm" onClick={() => onSwitchToFileGraph()}>
                Switch to file graph
              </Button>
            </div>
          )}

          {/* Diagram canvas */}
          {hasData && !loading && !error && (
            <div
              className="w-full h-full cursor-grab active:cursor-grabbing"
              onWheel={handleWheel}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
              onClick={handleSvgClick}
            >
              <div
                ref={svgContainerRef}
                className="origin-top-left"
                style={{
                  transform: `translate(${translate.x}px, ${translate.y}px) scale(${scale})`,
                  transformOrigin: '0 0',
                }}
              />
            </div>
          )}

          {/* Zoom controls */}
          <div className="absolute bottom-6 right-6 z-30 flex flex-col gap-1.5">
            <button
              onClick={handleZoomIn}
              title="Zoom in"
              className="w-8 h-8 rounded-lg bg-surface border border-line text-muted hover:bg-raised hover:text-text flex items-center justify-center transition-all shadow-md"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button
              onClick={handleZoomOut}
              title="Zoom out"
              className="w-8 h-8 rounded-lg bg-surface border border-line text-muted hover:bg-raised hover:text-text flex items-center justify-center transition-all shadow-md"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              onClick={fitToView}
              title="Fit to screen"
              className="w-8 h-8 rounded-lg bg-surface border border-line text-muted hover:bg-raised hover:text-text flex items-center justify-center transition-all shadow-md"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
          </div>

          {/* Legend */}
          <div className="absolute bottom-6 left-6 z-30 p-3 rounded-xl bg-surface/90 border border-line backdrop-blur-sm text-[11px] space-y-2 shadow-xl select-none">
            <div className="text-[10px] uppercase tracking-widest font-semibold text-subtle pb-1 border-b border-line">
              Layer colors
            </div>
            {[
              { label: 'Frontend', color: '#7FA3BD' },
              { label: 'Backend', color: '#E8935F' },
              { label: 'Code analysis', color: '#2EC866' },
              { label: 'Data stores', color: '#C46B4A' },
              { label: 'Other', color: '#8B8B8B' },
            ].map(item => (
              <div key={item.label} className="flex items-center gap-2.5">
                <span
                  className="w-3 h-3 rounded-sm border inline-block"
                  style={{ borderColor: item.color, backgroundColor: item.color + '20' }}
                />
                <span className="font-mono text-subtle">{item.label}</span>
              </div>
            ))}
            <div className="pt-1 border-t border-line space-y-1.5">
              <div className="flex items-center gap-2.5">
                <span className="w-5 h-0.5 inline-block rounded-full bg-line-strong" />
                <span className="font-mono text-subtle">Direct</span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="w-5 border-b border-dashed border-subtle inline-block" />
                <span className="font-mono text-subtle">Unresolved</span>
              </div>
            </div>
          </div>

          {/* Expand button for collapsed nodes */}
          {selectedNode?.isCollapsed && (
            <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-xl bg-surface border border-line shadow-2xl flex items-center gap-3 font-mono text-xs">
              <span className="text-text font-semibold">
                {selectedNode.role} {selectedNode.subtitle}
              </span>
              <div className="h-4 w-px bg-line" />
              <Button
                variant="white"
                size="sm"
                onClick={handleExpandNode}
              >
                Expand in file graph
              </Button>
            </div>
          )}
        </main>

        {/* Details drawer */}
        {selectedItemDetail && (
          <GraphDetailsDrawer
            item={selectedItemDetail}
            onClose={() => {
              setSelectedItemDetail(null);
              setSelectedNode(null);
            }}
            onSelectNode={handleDrawerSelectNode}
          />
        )}
      </div>

      {/* Footer */}
      <footer className="h-7 px-4 bg-surface/80 border-t border-line flex items-center justify-between shrink-0 text-[11px] font-mono text-subtle z-20">
        <div className="flex items-center gap-4">
          {model && (
            <>
              <span>
                <span className="text-text font-semibold">{model.stats.components}</span>
                {' '}components from{' '}
                <span className="text-muted">{model.stats.files}</span>
                {' '}files
              </span>
              <span>·</span>
              <span>{model.edges.length} edges</span>
              {model.stats.hiddenEdges > 0 && (
                <>
                  <span>·</span>
                  <span className="text-subtle">{model.stats.hiddenEdges} hidden</span>
                </>
              )}
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-subtle text-[10px]">
            Architecture view is built from parsed relationships; some links may be missing
          </span>
          <span className="w-1.5 h-1.5 rounded-full bg-green-bright" />
        </div>
      </footer>
    </div>
  );
};

// ─── Toggle button component ──────────────────────────────────────────────────

function ToggleButton({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 px-2 py-1 rounded text-[11px] font-mono transition-colors border ${
        active
          ? 'bg-green-soft border-green/30 text-green-bright'
          : 'bg-raised border-line text-subtle hover:text-muted'
      }`}
    >
      {active ? (
        <ToggleRight className="w-3.5 h-3.5" />
      ) : (
        <ToggleLeft className="w-3.5 h-3.5" />
      )}
      <span>{label}</span>
    </button>
  );
}

export default ArchitectureView;
