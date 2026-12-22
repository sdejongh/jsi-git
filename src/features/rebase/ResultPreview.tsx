import { CirclePause } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { GraphRow } from "@/bindings/GraphRow";
import { Badge, cn } from "@/components";
import { GraphCell, graphWidth } from "@/components/graph";
import { pushGraph } from "@/components/graph/lanes";
import { baseId, type Result, type ResultCommit } from "@/sequencer/simulate";
import { useDensity, useSettings } from "@/stores/settings";

const laneWidths = { guided: 16, compact: 10, visual: 18 };
const maxLanes = 6;

/** The rows from the newest, each with its part of the graph. */
function draw({ commits, tip }: Result): {
  rows: { commit: ResultCommit | null; graph: GraphRow }[];
  lanes: number;
} {
  const state = { lanes: [], nextColor: 0 };
  // A merge is made after everything it joins: the reverse of that order is a valid log.
  const ordered = [...commits].reverse();
  const at = ordered.findIndex(({ id }) => id === tip);
  if (at > 0) ordered.unshift(...ordered.splice(at, 1));
  const rows: { commit: ResultCommit | null; graph: GraphRow }[] = ordered.map((commit) => ({
    commit,
    graph: pushGraph(state, commit.id, commit.parents),
  }));
  rows.push({ commit: null, graph: pushGraph(state, baseId, []) });
  const lanes = Math.max(
    ...rows.map(({ graph }) =>
      Math.max(
        graph.lane,
        ...[...graph.incoming, ...graph.outgoing, ...graph.passing].map(({ lane }) => lane),
      ),
    ),
  );
  return { rows, lanes: lanes + 1 };
}

/** The history the plan makes, drawn again at each change. */
export function ResultPreview({
  result,
  branch,
  ontoLabel,
  before,
  oldestFirst,
}: {
  result: Result;
  branch: string | null;
  /** What the commits are applied on. */
  ontoLabel: string;
  /** Number of commits before. */
  before: number;
  oldestFirst: boolean;
}) {
  const { t } = useTranslation("rebase");
  const mode = useSettings((state) => state.mode);
  const { rows, lanes } = useMemo(() => draw(result), [result]);
  const height = Math.min(34, useDensity().row);
  const laneWidth = laneWidths[mode];
  const kept = result.commits.filter(({ isUnchanged }) => isUnchanged).length;
  const after = result.commits.length;
  return (
    <section aria-label={t("result.title")} className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-line border-b px-pad py-2 compact:py-1.5">
        <h3 className="font-semibold">{t("result.title")}</h3>
        <p className="text-muted text-sm">
          <span className="tabular">{t("result.counts", { before, after })}</span>
          {after > 0 && <span> · {t("result.kept", { count: kept })}</span>}
        </p>
      </header>
      <ol
        className={cn(
          "flex min-h-0 flex-1 overflow-y-auto py-1",
          oldestFirst ? "flex-col-reverse justify-end" : "flex-col",
        )}
      >
        {rows.map(({ commit, graph }) => (
          <li
            key={commit?.id ?? baseId}
            className="flex shrink-0 items-center gap-1.5 pr-pad pl-1 text-sm"
            style={{ height }}
          >
            <span className={cn("flex shrink-0", oldestFirst && "-scale-y-100")}>
              <GraphCell
                graph={graph}
                shape={commit?.isMerge ? "merge" : "commit"}
                isHead={commit !== null && commit.id === result.tip}
                height={height}
                laneWidth={laneWidth}
                maxLanes={maxLanes}
                width={graphWidth(lanes, laneWidth, maxLanes)}
              />
            </span>
            {commit === null ? (
              <span className="truncate text-muted">{t("result.base", { name: ontoLabel })}</span>
            ) : (
              <>
                {commit.id === result.tip && branch && <Badge tone="accent">{branch}</Badge>}
                {commit.branches.map((name) => (
                  <Badge key={name}>{name}</Badge>
                ))}
                <span
                  title={commit.subject}
                  className={cn("min-w-0 flex-1 truncate", commit.isUnchanged && "text-muted")}
                >
                  {commit.subject || t("noMessage")}
                </span>
                {commit.stops && (
                  <CirclePause className="size-3.5 shrink-0 text-modified" aria-label={t("result.stops")} />
                )}
                {!commit.isUnchanged && (
                  <span
                    title={t("result.newHelp")}
                    className="shrink-0 rounded-[5px] bg-added-soft px-1.5 py-px font-medium text-added text-xs"
                  >
                    {commit.sources.length > 1
                      ? t("result.combined", { count: commit.sources.length })
                      : t("result.new")}
                  </span>
                )}
              </>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
