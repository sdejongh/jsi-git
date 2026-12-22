import { cn } from "@/components";

export type SketchKind = "fastForward" | "commit" | "squash" | "rebase" | "none";

const gap = 26;
const top = 14;
const bottom = 46;
const most = 3;

/**
 * The shape the history takes: the current branch above, the other one below, and what is added in the
 * accent colour. Hidden from screen readers, because the sentence next to it says the same.
 */
export function Sketch({ kind, own, other }: { kind: SketchKind; own: number; other: number }) {
  const ours = Math.min(own, most);
  const theirs = Math.max(1, Math.min(other, most));
  const x = (step: number) => 12 + step * gap;
  const end = Math.max(ours, theirs) + 1;
  const width = x(end) + 14;
  const isForward = kind === "fastForward";
  const line = "fill-none stroke-[2.5]";
  const lane = (y: number, count: number) => Array.from({ length: count }, (_, i) => [x(i + 1), y] as const);
  // A curve from one row to the other, as in the graph.
  const curve = (x1: number, y1: number, x2: number, y2: number) =>
    `M ${x1} ${y1} C ${x1 + gap * 0.6} ${y1}, ${x2 - gap * 0.6} ${y2}, ${x2} ${y2}`;
  const target = isForward ? x(theirs) : x(end);
  return (
    <svg width={width} height={60} viewBox={`0 0 ${width} 60`} className="shrink-0" aria-hidden>
      {ours > 0 && <path d={`M ${x(0)} ${top} H ${x(ours)}`} className={cn(line, "stroke-line-control")} />}
      {kind !== "none" && (
        <>
          <path d={curve(x(0), top, x(1), bottom)} className={cn(line, "stroke-line-control")} />
          {theirs > 1 && (
            <path d={`M ${x(1)} ${bottom} H ${x(theirs)}`} className={cn(line, "stroke-line-control")} />
          )}
        </>
      )}
      {kind === "commit" && (
        <>
          <path d={`M ${x(ours)} ${top} H ${target}`} className={cn(line, "stroke-accent")} />
          <path d={curve(x(theirs), bottom, target, top)} className={cn(line, "stroke-accent")} />
        </>
      )}
      {kind === "squash" && (
        <>
          <path d={`M ${x(ours)} ${top} H ${target}`} className={cn(line, "stroke-accent")} />
          <path
            d={curve(x(theirs), bottom, target, top)}
            className={cn(line, "stroke-accent")}
            strokeDasharray="3 4"
          />
        </>
      )}
      {isForward && (
        <path
          d={curve(x(0), top, x(1), bottom)}
          className={cn(line, "stroke-accent")}
          strokeDasharray="3 4"
        />
      )}
      {[[x(0), top] as const, ...lane(top, ours), ...(kind === "none" ? [] : lane(bottom, theirs))].map(
        ([cx, cy]) => (
          <circle key={`${cx} ${cy}`} cx={cx} cy={cy} r={5} className="fill-subtle" />
        ),
      )}
      {(kind === "commit" || kind === "squash") && (
        <circle
          cx={target}
          cy={top}
          r={6.5}
          className={kind === "squash" ? "fill-raised stroke-2 stroke-accent" : "fill-accent"}
        />
      )}
      {(isForward || kind === "none") && (
        <circle
          cx={isForward ? target : x(ours)}
          cy={isForward ? bottom : top}
          r={8}
          className="fill-none stroke-2 stroke-accent"
        />
      )}
    </svg>
  );
}
