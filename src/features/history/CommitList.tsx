import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Avatar,
  EmptyState,
  ErrorState,
  PanelHeader,
  RelativeTime,
  Sha,
  SkeletonRows,
  VirtualList,
} from "@/components";
import { Decorations, targetMenuEntries, type ViewProps } from "@/extensions";
import { useLog } from "@/ipc/history";
import type { CommitRow } from "@/ipc/types";
import { useDensity, useSettings } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { GraphCell, graphWidth } from "./GraphCell";
import { RefBadge } from "./RefBadge";

const keyOf = (row: CommitRow) => row.sha;
const laneWidths = { guided: 16, compact: 11, visual: 20 };

export default function CommitList({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("history");
  const mode = useSettings((state) => state.mode);
  const height = useDensity().row;
  const { data, error, isPending, hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = useLog(repoId);
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const rows = useMemo(() => data?.pages.flatMap((page) => page.rows) ?? [], [data]);
  const laneWidth = laneWidths[mode];
  const width = useMemo(() => graphWidth(rows, laneWidth), [rows, laneWidth]);
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <PanelHeader title={t("title")} />
      {isPending ? (
        <SkeletonRows />
      ) : (
        <VirtualList
          items={rows}
          getKey={keyOf}
          getText={(row) => row.subject}
          label={t("title")}
          selectionMode="multiple"
          selectedKeys={selected}
          onSelectionChange={setSelected}
          onEndReached={loadMore}
          contextMenu={(commits) => targetMenuEntries("commit", { repoId, commits })}
          empty={<EmptyState title={t("empty")} description={t("emptyHelp")} />}
          rowClassName="rounded-none pl-1 compact:pl-0 visual:rounded-l-none"
          className="p-0 compact:p-0"
          renderRow={(row, { index }) => (
            <>
              <GraphCell
                row={row}
                previous={rows[index - 1]}
                height={height}
                laneWidth={laneWidth}
                width={width}
              />
              <div className="ml-1.5 flex min-w-0 flex-1 items-center gap-2">
                {row.refs.length > 0 && (
                  <span className="flex min-w-0 max-w-[50%] shrink-0 gap-1">
                    {row.refs.map((ref) => (
                      <RefBadge key={`${ref.kind}/${ref.name}`} label={ref} />
                    ))}
                  </span>
                )}
                <span className={row.parents.length > 1 ? "truncate text-muted" : "truncate"}>
                  {row.subject}
                </span>
              </div>
              <Decorations type="commit" target={{ repoId, commits: [row] }} />
              <span className="ml-3 hidden w-40 shrink-0 items-center gap-2 @min-[620px]:flex">
                <Avatar name={row.author.name} size={mode === "compact" ? 16 : 22} />
                <span className="truncate text-muted text-sm">{row.author.name}</span>
              </span>
              <Sha value={row.sha} className="ml-3 hidden w-[68px] shrink-0 text-xs @min-[760px]:block" />
              <RelativeTime
                value={row.authoredAt}
                short
                className="ml-3 w-16 shrink-0 text-right compact:ml-2 compact:w-11 text-sm text-subtle"
              />
            </>
          )}
        />
      )}
    </div>
  );
}
