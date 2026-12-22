import { Archive, FilePlus, MoreHorizontal, Plus } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  PanelHeader,
  RelativeTime,
  SkeletonRows,
  VirtualList,
} from "@/components";
import { Decorations, targetMenuEntries, type ViewProps } from "@/extensions";
import { usePruneSelection } from "@/extensions/selection";
import { useStashes } from "@/ipc/branch";
import type { StashEntry } from "@/ipc/types";
import { useDensity } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { apply, clear, drop, openCreate } from "./actions";
import { titleOf } from "./model";

const keyOf = (stash: StashEntry) => stash.oid;
const nameOf = (stash: StashEntry) => titleOf(stash).text;

export default function StashList({ repoId, viewId, params }: ViewProps) {
  const { t } = useTranslation("stash");
  const { data: stashes, error, refetch } = useStashes(repoId);
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const { row } = useDensity();
  useEffect(() => {
    if (typeof params.sha === "string") setSelected([params.sha]);
  }, [params, setSelected]);
  usePruneSelection(
    useMemo(() => stashes?.map(keyOf), [stashes]),
    selected,
    setSelected,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("title")}
        meta={stashes && <span className="tabular text-sm text-subtle">{stashes.length}</span>}
        actions={
          <>
            <Button size="sm" icon={Plus} onClick={() => void openCreate(repoId)}>
              {t("create.open")}
            </Button>
            {stashes && stashes.length > 0 && (
              <Menu
                align="end"
                trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
                entries={[
                  {
                    id: "clear",
                    label: t("clear.open"),
                    danger: true,
                    onSelect: () => void clear(repoId),
                  },
                ]}
              />
            )}
          </>
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !stashes ? (
        <SkeletonRows />
      ) : (
        <VirtualList
          items={stashes}
          getKey={keyOf}
          getText={nameOf}
          label={t("title")}
          rowHeight={Math.max(44, Math.round(row * 1.4))}
          selectedKeys={selected}
          onSelectionChange={(keys) => setSelected(keys)}
          onActivate={(stash) => void apply(repoId, stash)}
          onDelete={([stash]) => stash && void drop(repoId, stash)}
          contextMenu={([stash]) => (stash ? targetMenuEntries("stash", { repoId, stash }) : [])}
          empty={<EmptyState icon={Archive} title={t("empty")} guidance={t("emptyHelp")} />}
          renderRow={(stash) => {
            const { text, isAutomatic } = titleOf(stash);
            return (
              <>
                <Archive className="size-icon shrink-0 text-subtle" aria-hidden />
                <span className="ml-3 min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={isAutomatic ? "truncate text-muted italic" : "truncate"} title={text}>
                      {text}
                    </span>
                    {stash.hasUntracked && (
                      <FilePlus className="size-3.5 shrink-0 text-subtle" aria-label={t("hasUntracked")} />
                    )}
                    <Decorations type="stash" target={{ repoId, stash }} />
                  </span>
                  <span className="block truncate text-muted text-sm">
                    {stash.branch ? t("madeOn", { name: stash.branch }) : t("madeDetached")}
                  </span>
                </span>
                <RelativeTime value={stash.time * 1000} short className="ml-3 shrink-0 text-sm text-subtle" />
              </>
            );
          }}
        />
      )}
    </div>
  );
}
