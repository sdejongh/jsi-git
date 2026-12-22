import { laneColor } from "@/app/lanes";
import type { CommitRow, GraphEdge } from "@/ipc/types";

const maxLanes = 10;

export function graphWidth(rows: readonly CommitRow[], laneWidth: number): number {
  const lanes = rows.reduce((max, row) => Math.max(max, row.lane, ...row.edges.map((edge) => edge.to)), 0);
  return (Math.min(lanes, maxLanes) + 1) * laneWidth + 6;
}

interface GraphCellProps {
  row: CommitRow;
  /** Its edges arrive in the upper half of this row. */
  previous: CommitRow | undefined;
  height: number;
  laneWidth: number;
  width: number;
}

/** The part of the graph that belongs to one row: lines from above, the commit, lines to below. */
export function GraphCell({ row, previous, height, laneWidth, width }: GraphCellProps) {
  const x = (lane: number) => Math.min(lane, maxLanes) * laneWidth + laneWidth / 2 + 3;
  const middle = height / 2;
  // Each edge is drawn twice, once per row, and clipped: the curve crosses the border of the rows.
  const path = (edge: GraphEdge, top: number) => {
    const from = x(edge.from);
    const to = x(edge.to);
    if (from === to) return `M${from} ${top}V${top + height}`;
    return `M${from} ${top}C${from} ${top + height * 0.55} ${to} ${top + height * 0.45} ${to} ${top + height}`;
  };
  const head = row.refs.some((ref) => ref.kind === "head");
  const merge = row.parents.length > 1;
  const radius = Math.min(laneWidth * 0.32, 5);
  const edges: [GraphEdge, number][] = [
    ...(previous?.edges ?? []).map((edge): [GraphEdge, number] => [edge, middle - height]),
    ...row.edges.map((edge): [GraphEdge, number] => [edge, middle]),
  ];
  return (
    <svg width={width} height={height} aria-hidden="true" className="shrink-0 overflow-hidden">
      <g fill="none" strokeWidth={laneWidth > 14 ? 2 : 1.5}>
        {edges.map(([edge, top]) => (
          <path
            key={`${top}-${edge.from}-${edge.to}-${edge.color}`}
            d={path(edge, top)}
            stroke={laneColor(edge.color)}
          />
        ))}
      </g>
      <circle
        cx={x(row.lane)}
        cy={middle}
        r={merge ? radius * 0.8 : radius}
        fill={head ? "var(--surface)" : laneColor(row.color)}
        stroke={laneColor(row.color)}
        strokeWidth={head ? 2.5 : 0}
      />
    </svg>
  );
}
