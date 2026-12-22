import { memo } from "react";
import { laneColor } from "@/app/lanes";
import type { DrawnLine, DrawnRow } from "./layout";

export type NodeShape = "commit" | "merge" | "octopus" | "stash";

export interface GraphCellProps {
  graph: DrawnRow;
  shape: NodeShape;
  isHead: boolean;
  height: number;
  laneWidth: number;
  /** Lanes drawn side by side. The ones further right share one column, drawn faded. */
  maxLanes: number;
}

const padding = 4;

export function graphWidth(lanes: number, laneWidth: number, maxLanes: number): number {
  const columns = lanes > maxLanes ? maxLanes + 1 : Math.max(1, lanes);
  return columns * laneWidth + padding * 2;
}

/** The part of the graph that belongs to one row: lines from above, the commit, lines to below. */
export const GraphCell = memo(function GraphCell({
  graph,
  shape,
  isHead,
  height,
  laneWidth,
  maxLanes,
  width,
}: GraphCellProps & { width: number }) {
  const x = (lane: number) => Math.min(lane, maxLanes) * laneWidth + laneWidth / 2 + padding;
  const middle = height / 2;
  const centre = x(graph.lane);
  const stroke = laneWidth > 14 ? 2 : 1.5;
  const radius = Math.max(3.5, Math.min(laneWidth * 0.34, 5.5));
  const colour = laneColor(graph.color);
  const off = graph.lane >= maxLanes;

  const curve = (from: number, top: number, to: number, bottom: number) =>
    from === to
      ? `M${from} ${top}V${bottom}`
      : `M${from} ${top}C${from} ${top + (bottom - top) * 0.7} ${to} ${top + (bottom - top) * 0.3} ${to} ${bottom}`;
  const paths = (lines: DrawnLine[], d: (line: DrawnLine) => string, part: string) =>
    lines.map((line) => (
      <path
        key={`${part}${line.lane}`}
        d={d(line)}
        stroke={laneColor(line.color)}
        strokeDasharray={line.dashed ? "3 3" : undefined}
        opacity={line.lane >= maxLanes ? 0.45 : undefined}
      />
    ));

  return (
    <svg width={width} height={height} aria-hidden="true" className="shrink-0" data-shape={shape}>
      <g fill="none" strokeWidth={stroke}>
        {paths(graph.passing, (line) => curve(x(line.lane), 0, x(line.lane), height), "p")}
        {paths(graph.incoming, (line) => curve(x(line.lane), 0, centre, middle), "i")}
        {paths(graph.outgoing, (line) => curve(centre, middle, x(line.lane), height), "o")}
      </g>
      {off ? (
        // Further right than what is shown: a chevron says so, whatever the colour.
        <path
          d={`M${centre - 3} ${middle - 4}L${centre + 3} ${middle}L${centre - 3} ${middle + 4}`}
          fill="var(--surface)"
          stroke={colour}
          strokeWidth={1.5}
        />
      ) : shape === "stash" ? (
        <rect
          x={centre - radius}
          y={middle - radius}
          width={radius * 2}
          height={radius * 2}
          fill="var(--surface)"
          stroke={colour}
          strokeWidth={1.5}
          strokeDasharray="2.5 2"
        />
      ) : (
        <>
          {isHead && (
            <circle
              cx={centre}
              cy={middle}
              r={radius + 2.5}
              fill="var(--surface)"
              stroke="var(--fg)"
              strokeWidth={1.5}
            />
          )}
          <circle
            cx={centre}
            cy={middle}
            r={radius}
            fill={shape === "commit" ? colour : "var(--surface)"}
            stroke={colour}
            strokeWidth={shape === "commit" ? 0 : 2}
          />
          {shape === "octopus" && <circle cx={centre} cy={middle} r={radius * 0.4} fill={colour} />}
        </>
      )}
    </svg>
  );
});
