import { FolderCheck, FolderX, Layers, Lock, MoreHorizontal, Plus } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Worktree } from "@/bindings/Worktree";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  PanelHeader,
  SkeletonRows,
  VirtualList,
} from "@/components";
import { targetMenuEntries, type ViewProps } from "@/extensions";
import { openFolder } from "@/extensions/openFolder";
import { usePruneSelection } from "@/extensions/selection";
import type { RepoId } from "@/ipc/types";
import { useWorktreeContent, useWorktrees } from "@/ipc/worktree";
import { useDensity } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { openAdd, openRepair, prune, remove } from "./actions";
import { nameOf } from "./model";

const keyOf = (worktree: Worktree) => worktree.path;

export default function WorktreeList({ repoId, viewId, params }: ViewProps) {
  const { t } = useTranslation("worktrees");
  const { data: worktrees, error, refetch } = useWorktrees(repoId);
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const { row } = useDensity();
  useEffect(() => {
    if (typeof params.path === "string") setSelected([params.path]);
  }, [params, setSelected]);
  usePruneSelection(
    useMemo(() => worktrees?.map(keyOf), [worktrees]),
    selected,
    setSelected,
  );
  const isAlone = worktrees?.length === 1;
  const place = (worktree: Worktree) => {
    if (worktree.isBare) return t("bare");
    if (worktree.branch) return worktree.branch;
    return worktree.head ? t("detachedAt", { sha: worktree.head.slice(0, 8) }) : t("noCommit");
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("title")}
        meta={worktrees && <span className="tabular text-sm text-subtle">{worktrees.length}</span>}
        actions={
          <>
            <Button size="sm" icon={Plus} onClick={() => void openAdd(repoId)}>
              {t("add.open")}
            </Button>
            <Menu
              align="end"
              trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
              entries={[
                { id: "repair", label: t("repair.open"), onSelect: () => void openRepair(repoId) },
                { id: "prune", label: t("prune.open"), onSelect: () => void prune(repoId) },
              ]}
            />
          </>
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !worktrees ? (
        <SkeletonRows />
      ) : isAlone ? (
        <EmptyState
          icon={Layers}
          title={t("empty")}
          description={t("emptyHelp")}
          actions={
            <Button variant="primary" icon={Plus} onClick={() => void openAdd(repoId)}>
              {t("add.command")}
            </Button>
          }
        />
      ) : (
        <VirtualList
          items={worktrees}
          getKey={keyOf}
          getText={nameOf}
          getLabel={(worktree) =>
            [
              nameOf(worktree),
              place(worktree),
              worktree.isMain && t("main"),
              worktree.isCurrent && t("current"),
              worktree.lockReason !== null && t("locked"),
              worktree.prunableReason !== null && t("gone"),
            ]
              .filter(Boolean)
              .join(", ")
          }
          label={t("title")}
          rowHeight={Math.max(44, Math.round(row * 1.4))}
          selectedKeys={selected}
          onSelectionChange={(keys) => setSelected(keys)}
          onActivate={(worktree) => void openFolder(worktree.path)}
          onDelete={([worktree]) => worktree && void remove(repoId, worktree)}
          contextMenu={([worktree]) => (worktree ? targetMenuEntries("worktree", { repoId, worktree }) : [])}
          renderRow={(worktree) => {
            const isGone = worktree.prunableReason !== null;
            const Icon = isGone ? FolderX : worktree.isCurrent ? FolderCheck : Layers;
            return (
              <>
                <Icon
                  className={`size-icon shrink-0 ${worktree.isCurrent ? "text-accent-text" : isGone ? "text-modified" : "text-subtle"}`}
                  aria-hidden
                />
                <span className="ml-3 min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className={`truncate ${worktree.isCurrent ? "font-semibold" : ""}`}
                      title={worktree.path}
                    >
                      {nameOf(worktree)}
                    </span>
                    {worktree.isMain && <Badge>{t("main")}</Badge>}
                    {worktree.lockReason !== null && (
                      <Lock className="size-3.5 shrink-0 text-subtle" aria-hidden />
                    )}
                  </span>
                  <span className="block truncate text-muted text-sm">{place(worktree)}</span>
                </span>
                {isGone ? (
                  <Badge tone="modified">{t("gone")}</Badge>
                ) : (
                  <Changes repoId={repoId} worktree={worktree} />
                )}
              </>
            );
          }}
        />
      )}
    </div>
  );
}

function Changes({ repoId, worktree }: { repoId: RepoId; worktree: Worktree }) {
  const { t } = useTranslation("worktrees");
  const { data } = useWorktreeContent(repoId, worktree);
  const count = data ? data.changed.length + data.untracked.length : 0;
  if (count === 0) return null;
  return <span className="ml-3 shrink-0 text-modified text-sm">{t("changes", { count })}</span>;
}
