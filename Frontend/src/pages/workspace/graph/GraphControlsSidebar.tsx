import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Search,
  SlidersHorizontal,
  Folder,
  Check,
  Minus,
  PanelLeftClose,
  X,
} from 'lucide-react';
import type { EdgeKind } from '../../../types/api';
import { ALL_EDGE_KINDS, type FolderTreeItem, type GraphFilterState } from './graphFilters';
import { RELATIONSHIP_STYLE_META } from './graphTheme';

export type { FolderTreeItem, GraphFilterState };

export interface GraphControlsSidebarProps {
  filters: GraphFilterState;
  onChangeFilters: (filters: GraphFilterState) => void;
  folderStructure: Record<string, FolderTreeItem[]>;
  edgeKindCounts: Map<EdgeKind, number>;
  hiddenNoiseCount: number;
  hiddenTestsCount: number;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSelectAllFiles: () => void;
  onSelectNoneFiles: () => void;
  isOpen: boolean;
  onToggleOpen: () => void;
}

const CompactCheckbox: React.FC<{ checked: boolean; indeterminate?: boolean }> = ({
  checked,
  indeterminate = false,
}) => {
  if (checked) {
    return (
      <span className="w-3.5 h-3.5 rounded-[3px] bg-green flex items-center justify-center text-black shrink-0">
        <Check className="w-2.5 h-2.5 stroke-[3]" />
      </span>
    );
  }
  if (indeterminate) {
    return (
      <span className="w-3.5 h-3.5 rounded-[3px] bg-green-soft border border-green flex items-center justify-center text-green-bright shrink-0">
        <Minus className="w-2.5 h-2.5 stroke-[3]" />
      </span>
    );
  }
  return (
    <span className="w-3.5 h-3.5 rounded-[3px] border border-line-strong bg-ide shrink-0" />
  );
};

export const GraphControlsSidebar: React.FC<GraphControlsSidebarProps> = ({
  filters,
  onChangeFilters,
  folderStructure,
  edgeKindCounts,
  hiddenNoiseCount,
  hiddenTestsCount,
  searchQuery,
  onSearchChange,
  onSelectAllFiles,
  onSelectNoneFiles,
  isOpen,
  onToggleOpen,
}) => {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    visibility: true,
    relationships: true,
    files: true,
  });

  const toggleSection = (key: string) => {
    setOpenSections(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const allSidebarPaths = useMemo(() => {
    const list: string[] = [];
    Object.values(folderStructure).forEach(files => {
      files.forEach(f => list.push(f.path));
    });
    return list;
  }, [folderStructure]);

  const isFileSelected = (path: string) =>
    filters.selectedFilePaths === null || filters.selectedFilePaths.has(path);

  const handleToggleFile = (path: string) => {
    const next = new Set(
      filters.selectedFilePaths === null ? allSidebarPaths : filters.selectedFilePaths
    );
    if (next.has(path)) next.delete(path);
    else next.add(path);
    onChangeFilters({ ...filters, selectedFilePaths: next });
  };

  const handleToggleFolder = (folderName: string) => {
    const files = folderStructure[folderName] || [];
    const allSelected = files.every(f => isFileSelected(f.path));
    const next = new Set(
      filters.selectedFilePaths === null ? allSidebarPaths : filters.selectedFilePaths
    );

    if (allSelected) {
      files.forEach(f => next.delete(f.path));
    } else {
      files.forEach(f => next.add(f.path));
    }
    onChangeFilters({ ...filters, selectedFilePaths: next });
  };

  const handleToggleEdgeKind = (kind: EdgeKind) => {
    onChangeFilters({
      ...filters,
      enabledEdgeKinds: {
        ...filters.enabledEdgeKinds,
        [kind]: !filters.enabledEdgeKinds[kind],
      },
    });
  };

  const filteredFolderEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const entries = Object.entries(folderStructure)
      .filter(([, files]) => files.length > 0)
      .sort(([a], [b]) => a.localeCompare(b));

    if (!q) return entries;
    return entries
      .map(([folderName, files]) => {
        if (folderName.toLowerCase().includes(q)) return [folderName, files] as const;
        const matching = files.filter(
          f => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
        );
        return [folderName, matching] as const;
      })
      .filter(([, files]) => files.length > 0);
  }, [folderStructure, searchQuery]);

  if (!isOpen) return null;

  return (
    <aside
      aria-label="Graph Controls"
      className="w-[252px] h-full bg-surface border-r border-line flex flex-col shrink-0 select-none overflow-hidden font-sans text-xs z-20"
    >
      {/* Header */}
      <div className="h-10 px-3 border-b border-line flex items-center justify-between shrink-0 bg-surface">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="w-3.5 h-3.5 text-muted" />
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-text">
            Filters
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleOpen}
          className="text-subtle hover:text-text p-1 rounded transition-colors cursor-pointer"
          aria-label="Collapse filters sidebar"
          title="Collapse sidebar"
        >
          <PanelLeftClose className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Compact inline filter search */}
      <div className="p-2.5 border-b border-line">
        <div className="relative">
          <Search className="w-3 h-3 text-subtle absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => onSearchChange(e.target.value)}
            placeholder="Filter tree & highlight..."
            className="w-full bg-ide border border-line focus:border-line-strong rounded pl-7 pr-6 py-1.5 text-[11px] text-text placeholder:text-subtle font-mono outline-none transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-subtle hover:text-text p-0.5 rounded"
              aria-label="Clear search"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Accordion Sections */}
      <div className="flex-1 overflow-y-auto divide-y divide-line">
        {/* 1. NOISE & VISIBILITY */}
        <div className="p-2.5 space-y-1.5">
          <button
            type="button"
            onClick={() => toggleSection('visibility')}
            className="w-full flex items-center justify-between text-muted hover:text-text font-mono text-[10px] font-semibold uppercase tracking-wider py-0.5 cursor-pointer"
          >
            <span>Scope & Noise</span>
            {openSections.visibility ? (
              <ChevronDown className="w-3 h-3 text-subtle" />
            ) : (
              <ChevronRight className="w-3 h-3 text-subtle" />
            )}
          </button>

          {openSections.visibility && (
            <div className="space-y-1 pt-0.5 font-sans text-[11px]">
              <button
                type="button"
                onClick={() =>
                  onChangeFilters({
                    ...filters,
                    hideGeneratedNoise: !filters.hideGeneratedNoise,
                  })
                }
                className="w-full flex items-center justify-between px-2 py-1.5 rounded bg-raised/40 hover:bg-raised border border-line/70 cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <CompactCheckbox checked={filters.hideGeneratedNoise} />
                  <span className="text-text truncate">Hide build & artifacts</span>
                </div>
                {hiddenNoiseCount > 0 && (
                  <span className="font-mono text-[10px] text-subtle shrink-0">
                    -{hiddenNoiseCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  onChangeFilters({ ...filters, hideTests: !filters.hideTests })
                }
                className="w-full flex items-center justify-between px-2 py-1.5 rounded bg-raised/40 hover:bg-raised border border-line/70 cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <CompactCheckbox checked={filters.hideTests} />
                  <span className="text-text truncate">Hide test files</span>
                </div>
                {hiddenTestsCount > 0 && (
                  <span className="font-mono text-[10px] text-subtle shrink-0">
                    -{hiddenTestsCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  onChangeFilters({ ...filters, showIsolated: !filters.showIsolated })
                }
                className="w-full flex items-center justify-between px-2 py-1.5 rounded bg-raised/40 hover:bg-raised border border-line/70 cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <CompactCheckbox checked={filters.showIsolated} />
                  <span className="text-text truncate">Show isolated nodes</span>
                </div>
              </button>
            </div>
          )}
        </div>

        {/* 2. RELATIONSHIPS */}
        <div className="p-2.5 space-y-1.5">
          <button
            type="button"
            onClick={() => toggleSection('relationships')}
            className="w-full flex items-center justify-between text-muted hover:text-text font-mono text-[10px] font-semibold uppercase tracking-wider py-0.5 cursor-pointer"
          >
            <span>Relationships</span>
            {openSections.relationships ? (
              <ChevronDown className="w-3 h-3 text-subtle" />
            ) : (
              <ChevronRight className="w-3 h-3 text-subtle" />
            )}
          </button>

          {openSections.relationships && (
            <div className="space-y-1 pt-0.5 font-mono text-[11px]">
              {ALL_EDGE_KINDS.map(kind => {
                const meta = RELATIONSHIP_STYLE_META[kind];
                const count = edgeKindCounts.get(kind) || 0;
                const checked = Boolean(filters.enabledEdgeKinds[kind]);
                // Keep structural edges hidden unless present in current graph mode or already enabled
                if (count === 0 && (kind === 'contains' || kind === 'has_chunk') && !checked) {
                  return null;
                }
                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => handleToggleEdgeKind(kind)}
                    className="w-full flex items-center justify-between px-2 py-1.5 rounded bg-raised/40 hover:bg-raised border border-line/70 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <CompactCheckbox checked={checked} />
                      <span
                        className="w-4 h-0.5 rounded-full shrink-0"
                        style={{
                          backgroundColor: meta.dashed ? 'transparent' : meta.stroke,
                          borderBottom: meta.dashed ? `1.5px dashed ${meta.stroke}` : undefined,
                        }}
                      />
                      <span className="text-text truncate">{meta.label}</span>
                    </div>
                    {count > 0 && (
                      <span className="text-[10px] text-subtle shrink-0">{count}</span>
                    )}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() =>
                  onChangeFilters({ ...filters, showUnresolved: !filters.showUnresolved })
                }
                className="w-full flex items-center justify-between px-2 py-1.5 rounded bg-raised/40 hover:bg-raised border border-line/70 cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <CompactCheckbox checked={filters.showUnresolved} />
                  <span className="w-4 border-b border-dashed border-ember shrink-0" />
                  <span className="text-muted truncate">UNRESOLVED</span>
                </div>
              </button>
            </div>
          )}
        </div>

        {/* 3. FILES TREE */}
        <div className="p-2.5 space-y-2">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => toggleSection('files')}
              className="flex items-center gap-1 cursor-pointer text-muted hover:text-text font-mono text-[10px] font-semibold uppercase tracking-wider py-0.5"
            >
              <span>Files</span>
              {openSections.files ? (
                <ChevronDown className="w-3 h-3 text-subtle" />
              ) : (
                <ChevronRight className="w-3 h-3 text-subtle" />
              )}
            </button>

            <div className="flex items-center gap-1.5 font-mono text-[10px]">
              <button
                type="button"
                onClick={onSelectAllFiles}
                className="text-subtle hover:text-green-bright transition-colors cursor-pointer"
              >
                All
              </button>
              <span className="text-line-strong">/</span>
              <button
                type="button"
                onClick={onSelectNoneFiles}
                className="text-subtle hover:text-text transition-colors cursor-pointer"
              >
                None
              </button>
            </div>
          </div>

          {openSections.files && (
            <div className="space-y-1.5 font-mono text-[11px]">
              {filteredFolderEntries.map(([folderName, files]) => {
                const selectedCount = files.filter(f => isFileSelected(f.path)).length;
                const isAllSelected = selectedCount === files.length && files.length > 0;
                const isSomeSelected = selectedCount > 0 && selectedCount < files.length;

                return (
                  <div key={folderName} className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => handleToggleFolder(folderName)}
                      className="w-full flex items-center justify-between px-2 py-1 rounded bg-raised/60 hover:bg-raised border border-line/70 cursor-pointer transition-colors"
                    >
                      <div className="flex items-center gap-1.5 truncate">
                        <CompactCheckbox
                          checked={isAllSelected}
                          indeterminate={isSomeSelected}
                        />
                        <Folder className="w-3 h-3 text-slate shrink-0" />
                        <span className="text-text font-medium truncate text-[11px]">
                          {folderName}
                        </span>
                      </div>
                      <span className="text-[10px] text-subtle shrink-0 ml-1">
                        {selectedCount}/{files.length}
                      </span>
                    </button>

                    <div className="pl-3 space-y-0.5">
                      {files.map(file => {
                        const checked = isFileSelected(file.path);
                        return (
                          <button
                            key={file.path}
                            type="button"
                            onClick={() => handleToggleFile(file.path)}
                            className={`w-full flex items-center justify-between py-0.5 px-1.5 rounded cursor-pointer transition-colors text-[11px] ${
                              checked
                                ? 'text-muted hover:text-text hover:bg-raised/50'
                                : 'text-subtle opacity-55 hover:opacity-90'
                            }`}
                            title={file.path}
                          >
                            <span className="truncate">{file.name}</span>
                            <CompactCheckbox checked={checked} />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {filteredFolderEntries.length === 0 && (
                <div className="py-3 text-center text-[11px] text-subtle">
                  No matching files
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};

export default GraphControlsSidebar;
