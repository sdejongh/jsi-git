import { ChartColumn, Crosshair, GitCommitVertical, SearchX } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Banner,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  type ListHandle,
  openDialog,
  PanelHeader,
  SkeletonRows,
} from "@/components";
import { CommitGraph } from "@/components/graph";
import type { ViewProps } from "@/extensions";
import { type HistorySearch, useIncomingParams } from "@/extensions/links";
import { useBranches, useTags } from "@/ipc/branch";
import { useLog, useLogStashes } from "@/ipc/history";
import { useViewSelection } from "@/stores/workspace";
import { FilterButton, FilterChips, SearchRow } from "./FilterBar";
import { GoToDialog } from "./GoToDialog";
import { activeFilters, type Filters, toQuery } from "./query";
import { StatisticsDialog } from "./StatisticsDialog";
import { showCommit, useFilters, useHistory } from "./store";

/** Typing should not start a `git log` at every letter. */
function useSettled(filters: Filters, delay = 250): Filters {
  const [settled, setSettled] = useState(filters);
  const typed = `${filters.text}\0${filters.author}\0${filters.path}\0${filters.content}`;
  const before = useRef(typed);
  useEffect(() => {
    // Only text waits: a box ticked or a chip removed applies at once.
    const wait = before.current !== typed ? delay : 0;
    before.current = typed;
    const timer = setTimeout(() => setSettled(filters), wait);
    return () => clearTimeout(timer);
  }, [filters, typed, delay]);
  return settled;
}

export default function HistoryList({ repoId, viewId, params }: ViewProps) {
  const { t, i18n } = useTranslation("history");
  const filters = useFilters(repoId);
  const settled = useSettled(filters);
  const query = useMemo(() => toQuery(settled), [settled]);
  const clearFilters = useHistory((state) => state.clearFilters);
  const log = useLog(repoId, query);
  const { data, error, isPending, hasNextPage, isFetchingNextPage, isPlaceholderData, fetchNextPage } = log;
  const rows = useMemo(() => data?.pages.flatMap((page) => page.rows) ?? [], [data]);
  const filtered = activeFilters(settled).length > 0;
  const graphHidden = rows.length > 0 && rows[0]?.graph === null;
  // A stash is shown in the whole history, not in a narrowed one.
  const stashes = useLogStashes(repoId, !filtered);
  const branches = useBranches(repoId).data;
  const tags = useTags(repoId).data;
  const [selected, setSelected] = useViewSelection(repoId, viewId);

  const hasMore = hasNextPage && !isPlaceholderData;
  const loadMore = useCallback(() => {
    if (hasMore && !isFetchingNextPage) void fetchNextPage();
  }, [hasMore, isFetchingNextPage, fetchNextPage]);

  // Another view asks to search the history: see @/extensions/links.
  useIncomingParams(repoId, viewId, params, ({ search }) => {
    if (!search) return;
    clearFilters(repoId);
    useHistory.getState().setFilters(repoId, search as HistorySearch);
  });

  const handle = useRef<ListHandle>(null);
  const target = useHistory((state) => state.reveal[repoId]);
  const setReveal = useHistory((state) => state.setReveal);
  const [missing, setMissing] = useState<string | null>(null);
  // Other views link to a commit with navigate("history", { sha }).
  useEffect(() => {
    if (typeof params.sha === "string") showCommit(repoId, params.sha);
  }, [params, repoId]);
  useEffect(() => {
    if (!target) return;
    setMissing(null);
  }, [target]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rows` says when the list may hold the target
  useEffect(() => {
    if (!target || isPending || isPlaceholderData || isFetchingNextPage) return;
    if (handle.current?.reveal(target)) setReveal(repoId, undefined);
    else if (hasNextPage) void fetchNextPage();
    else {
      setMissing(target);
      setReveal(repoId, undefined);
    }
  }, [target, rows, isPending, isPlaceholderData, isFetchingNextPage, hasNextPage]);

  const count = rows.length.toLocaleString(i18n.language);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("title")}
        meta={
          rows.length > 0 && (
            <span className="tabular truncate text-sm text-subtle">
              {hasNextPage ? t("countMore", { total: count }) : t("count", { count: rows.length })}
            </span>
          )
        }
        actions={
          <>
            <IconButton
              icon={Crosshair}
              size="sm"
              label={t("goTo.title")}
              shortcut="mod+g"
              onClick={() => void openDialog(<GoToDialog repoId={repoId} />)}
            />
            <IconButton
              icon={ChartColumn}
              size="sm"
              label={t("statistics.title")}
              onClick={() => void openDialog(<StatisticsDialog repoId={repoId} />)}
            />
            <FilterButton repoId={repoId} />
          </>
        }
      />
      <SearchRow repoId={repoId} />
      <FilterChips repoId={repoId} />
      {graphHidden && (
        <p role="status" className="shrink-0 border-line border-b bg-sunken px-pad py-1 text-muted text-sm">
          {t("graphHidden")}
        </p>
      )}
      {target && (
        <Banner
          title={t("goTo.searching", { hash: target.slice(0, 8) })}
          actions={
            <Button size="sm" onClick={() => setReveal(repoId, undefined)}>
              {t("goTo.stop")}
            </Button>
          }
        >
          {t("goTo.read", { total: count })}
        </Banner>
      )}
      {missing && (
        <Banner
          tone="warning"
          title={t("goTo.missing", { hash: missing.slice(0, 8) })}
          onDismiss={() => setMissing(null)}
          actions={
            filtered && (
              <Button
                size="sm"
                onClick={() => {
                  clearFilters(repoId);
                  setReveal(repoId, missing);
                  setMissing(null);
                }}
              >
                {t("filters.clear")}
              </Button>
            )
          }
        />
      )}
      {error ? (
        <ErrorState error={error} onRetry={() => void log.refetch()} />
      ) : isPending ? (
        <SkeletonRows />
      ) : (
        <CommitGraph
          repoId={repoId}
          rows={rows}
          stashes={filtered ? undefined : stashes.data}
          branches={branches}
          tags={tags}
          label={t("title")}
          selectedKeys={selected}
          onSelectionChange={setSelected}
          hasMore={hasMore}
          onLoadMore={loadMore}
          handle={handle}
          empty={
            filtered ? (
              <EmptyState
                icon={SearchX}
                title={t("filters.noResult")}
                description={t("filters.noResultHelp")}
                actions={<Button onClick={() => clearFilters(repoId)}>{t("filters.clear")}</Button>}
              />
            ) : (
              <EmptyState icon={GitCommitVertical} title={t("empty")} description={t("emptyHelp")} />
            )
          }
        />
      )}
      <p role="status" className="sr-only">
        {isFetchingNextPage ? t("loadingMore") : ""}
      </p>
    </div>
  );
}
