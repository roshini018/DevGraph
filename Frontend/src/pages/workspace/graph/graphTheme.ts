/**
 * Shared visual tokens and semantic palette for DevGraph graph visualizations.
 * Strictly aligned with Frontend/tailwind.config.js (near-black dark palette).
 */

import type { EdgeKind, SymbolKind } from '../../../types/api';

export interface NodeStyleMeta {
  label: string;
  shortLabel: string;
  accentHex: string;
  accentBorderClass: string;
  badgeClass: string;
  iconColorClass: string;
  minimapHex: string;
}

export const NODE_STYLE_META: Record<SymbolKind | 'module_cluster', NodeStyleMeta> = {
  file: {
    label: 'File',
    shortLabel: 'FILE',
    accentHex: '#7FA3BD',
    accentBorderClass: 'border-l-slate',
    badgeClass: 'bg-raised text-slate border-line',
    iconColorClass: 'text-slate',
    minimapHex: '#7FA3BD',
  },
  class: {
    label: 'Class',
    shortLabel: 'CLASS',
    accentHex: '#E8935F',
    accentBorderClass: 'border-l-ember',
    badgeClass: 'bg-ember/10 text-ember border-ember/30',
    iconColorClass: 'text-ember',
    minimapHex: '#E8935F',
  },
  function: {
    label: 'Function',
    shortLabel: 'FN',
    accentHex: '#1BA94C',
    accentBorderClass: 'border-l-green',
    badgeClass: 'bg-green-soft text-green-bright border-green/30',
    iconColorClass: 'text-green-bright',
    minimapHex: '#1BA94C',
  },
  method: {
    label: 'Method',
    shortLabel: 'METHOD',
    accentHex: '#9DB08F',
    accentBorderClass: 'border-l-sage',
    badgeClass: 'bg-sage/10 text-sage border-sage/30',
    iconColorClass: 'text-sage',
    minimapHex: '#9DB08F',
  },
  interface: {
    label: 'Interface',
    shortLabel: 'IFACE',
    accentHex: '#7FA3BD',
    accentBorderClass: 'border-l-slate',
    badgeClass: 'bg-slate/10 text-slate border-slate/30',
    iconColorClass: 'text-slate',
    minimapHex: '#7FA3BD',
  },
  import: {
    label: 'Import',
    shortLabel: 'IMPORT',
    accentHex: '#A1A1A1',
    accentBorderClass: 'border-l-line-strong',
    badgeClass: 'bg-raised text-muted border-line',
    iconColorClass: 'text-muted',
    minimapHex: '#737373',
  },
  module: {
    label: 'Module',
    shortLabel: 'MOD',
    accentHex: '#7FA3BD',
    accentBorderClass: 'border-l-slate',
    badgeClass: 'bg-raised text-slate border-line-strong',
    iconColorClass: 'text-slate',
    minimapHex: '#7FA3BD',
  },
  variable: {
    label: 'Variable',
    shortLabel: 'VAR',
    accentHex: '#A1A1A1',
    accentBorderClass: 'border-l-muted',
    badgeClass: 'bg-raised text-muted border-line',
    iconColorClass: 'text-muted',
    minimapHex: '#737373',
  },
  module_cluster: {
    label: 'Folder',
    shortLabel: 'DIR',
    accentHex: '#7FA3BD',
    accentBorderClass: 'border-l-slate',
    badgeClass: 'bg-raised text-text border-line-strong',
    iconColorClass: 'text-slate',
    minimapHex: '#3D3D3D',
  },
};

export interface RelationshipStyleMeta {
  kind: EdgeKind;
  label: string;
  stroke: string;
  labelBg: string;
  labelBorder: string;
  labelText: string;
  dashed?: boolean;
  description: string;
}

export const RELATIONSHIP_STYLE_META: Record<EdgeKind, RelationshipStyleMeta> = {
  calls: {
    kind: 'calls',
    label: 'CALLS',
    stroke: '#1BA94C',
    labelBg: 'rgba(11, 42, 26, 0.92)',
    labelBorder: 'rgba(27, 169, 76, 0.45)',
    labelText: '#00EA64',
    description: 'Function or method invocation',
  },
  imports: {
    kind: 'imports',
    label: 'IMPORTS',
    stroke: '#7FA3BD',
    labelBg: 'rgba(17, 17, 17, 0.94)',
    labelBorder: 'rgba(127, 163, 189, 0.45)',
    labelText: '#7FA3BD',
    description: 'Module or file import dependency',
  },
  inherits: {
    kind: 'inherits',
    label: 'INHERITS',
    stroke: '#E8935F',
    labelBg: 'rgba(23, 18, 14, 0.94)',
    labelBorder: 'rgba(232, 147, 95, 0.45)',
    labelText: '#E8935F',
    description: 'Class or interface inheritance',
  },
  defines: {
    kind: 'defines',
    label: 'DEFINES',
    stroke: '#9DB08F',
    labelBg: 'rgba(17, 17, 17, 0.94)',
    labelBorder: 'rgba(157, 176, 143, 0.4)',
    labelText: '#9DB08F',
    description: 'File or class symbol declaration',
  },
  contains: {
    kind: 'contains',
    label: 'CONTAINS',
    stroke: '#737373',
    labelBg: 'rgba(17, 17, 17, 0.94)',
    labelBorder: 'rgba(115, 115, 115, 0.45)',
    labelText: '#A1A1A1',
    dashed: true,
    description: 'Repository or folder containment',
  },
  has_chunk: {
    kind: 'has_chunk',
    label: 'HAS_CHUNK',
    stroke: '#C46B4A',
    labelBg: 'rgba(23, 15, 13, 0.94)',
    labelBorder: 'rgba(196, 107, 74, 0.45)',
    labelText: '#C46B4A',
    dashed: true,
    description: 'Indexed code chunk association',
  },
};

export const UNRESOLVED_EDGE_STYLE = {
  stroke: '#E8935F',
  labelText: '#E8935F',
  labelBorder: 'rgba(232, 147, 95, 0.4)',
  dashArray: '5 4',
};

export const CANVAS_PALETTE = {
  bg: '#0A0A0A',
  surface: '#111111',
  raised: '#171717',
  ide: '#0D0D0D',
  line: '#262626',
  lineStrong: '#3D3D3D',
  gridDot: '#1F1F1F',
  minimapMask: 'rgba(10, 10, 10, 0.84)',
};
