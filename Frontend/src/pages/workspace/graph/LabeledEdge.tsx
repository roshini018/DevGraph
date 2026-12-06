import React, { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type EdgeProps,
} from '@xyflow/react';
import type { EdgeKind } from '../../../types/api';
import { RELATIONSHIP_STYLE_META, UNRESOLVED_EDGE_STYLE } from './graphTheme';

export interface LabeledEdgeData extends Record<string, unknown> {
  primaryKind?: EdgeKind | string;
  calls?: number;
  imports?: number;
  inherits?: number;
  defines?: number;
  contains?: number;
  has_chunk?: number;
  totalCount?: number;
  unresolved?: number;
  resolved?: boolean;
  line?: number;
  summary?: string;
  sourceName?: string;
  targetName?: string;
  isHovered?: boolean;
  isSelected?: boolean;
  isDimmed?: boolean;
}

const LabeledEdgeInner: React.FC<EdgeProps> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style = {},
  markerEnd,
  data,
}) => {
  const d = (data ?? {}) as LabeledEdgeData;
  const rawKind = (d.primaryKind || 'calls') as EdgeKind;
  const styleMeta = RELATIONSHIP_STYLE_META[rawKind] || RELATIONSHIP_STYLE_META.calls;

  const isSelectedOrHovered = Boolean(d.isHovered || d.isSelected);
  const countSuffix = (d.totalCount ?? 1) > 1 ? ` (${d.totalCount})` : '';
  const label = `${styleMeta.label}${countSuffix}`;

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.24,
  });

  const isUnresolved = d.resolved === false || (d.unresolved ?? 0) > 0;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={style}
        markerEnd={markerEnd}
      />

      {isSelectedOrHovered && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'none',
              zIndex: d.isHovered ? 30 : 20,
              background: isUnresolved ? 'rgba(23, 18, 14, 0.96)' : styleMeta.labelBg,
              border: `1px ${isUnresolved ? 'dashed' : 'solid'} ${
                isUnresolved ? UNRESOLVED_EDGE_STYLE.labelBorder : styleMeta.labelBorder
              }`,
              borderRadius: 4,
              padding: '2px 6px',
              fontSize: 10,
              fontFamily: '"Geist Mono Variable", "Geist Mono", monospace',
              fontWeight: 600,
              letterSpacing: '0.04em',
              color: isUnresolved ? UNRESOLVED_EDGE_STYLE.labelText : styleMeta.labelText,
              whiteSpace: 'nowrap',
              userSelect: 'none',
            }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

export const LabeledEdge = memo(LabeledEdgeInner);
export default LabeledEdge;
