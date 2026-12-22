import {
  ExternalLink,
  FolderInput,
  FolderSearch,
  Lock,
  LockOpen,
  MoreHorizontal,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Worktree } from "@/bindings/Worktree";
import {
  Badge,
  Banner,
  Button,
  ErrorState,
  Explain,
  Fact,
  Facts,
  IconButton,
  Menu,
  PanelHeader,
  PathList,
  Sha,
  SkeletonRows,
} from "@/components";
import { openCommit } from "@/components/refs";
import { navigate, targetMenuEntries, type ViewProps } from "@/extensions";
import { openFolder } from "@/extensions/openFolder";
import type { RepoId } from "@/ipc/types";
import { useWorktreeContent, useWorktrees } from "@/ipc/worktree";
import { useViewSelection } from "@/stores/workspace";
import { openLock, openMove, openRepair, prune, remove, unlock } from "./actions";
import { nameOf } from "./model";

export default function WorktreeDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("worktrees");
  const { data } = useWorktrees(repoId);
  const [[path]] = useViewSelection(repoId, viewId);
  if (!data) return <SkeletonRows />;
  const worktree = data.find((item) => item.path === path);
  if (!worktree) return <PanelHeader title={t("missing")} />;
  return <Detail key={worktree.path} repoId={repoId} worktree={worktree} />;
}

function Detail({ repoId, worktree }: { repoId: RepoId; worktree: Worktree }) {
  const { t } = useTranslation("worktrees");
  const { path, head, branch, lockReason, prunableReason, isMain, isCurrent, isBare } = worktree;
  const isGone = prunableReason !== null;
  const canChange = !isMain && !isGone;
  return (
    <>
      <PanelHeader
        title={t("detail")}
        actions={
          <Menu
            align="end"
            trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
            entries={() => targetMenuEntries("worktree", { repoId, worktree })}
          />
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-line border-b px-pad py-3 compact:py-2">
          <h3 className="flex flex-wrap items-center gap-2 font-semibold text-lg">
            <span className="select-text break-all">{nameOf(worktree)}</span>
            {isMain && <Badge>{t("main")}</Badge>}
            {isCurrent && <Badge tone="accent">{t("current")}</Badge>}
            {lockReason !== null && <Badge icon={Lock}>{t("locked")}</Badge>}
          </h3>
          {!isGone && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {!isCurrent && (
                <Button size="sm" variant="primary" icon={ExternalLink} onClick={() => void openFolder(path)}>
                  {t("open")}
                </Button>
              )}
              {canChange && (
                <>
                  <Button size="sm" icon={FolderInput} onClick={() => void openMove(repoId, worktree)}>
                    {t("move.open")}
                  </Button>
                  {lockReason === null ? (
                    <Button size="sm" icon={Lock} onClick={() => void openLock(repoId, worktree)}>
                      {t("lock.open")}
                    </Button>
                  ) : (
                    <Button size="sm" icon={LockOpen} onClick={() => void unlock(repoId, worktree)}>
                      {t("lock.unlock")}
                    </Button>
                  )}
                  {!isCurrent && (
                    <Button size="sm" icon={Trash2} onClick={() => void remove(repoId, worktree)}>
                      {t("remove.open")}
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          <Explain className="mt-3">{t("tip")}</Explain>
        </div>
        {isGone && (
          <Banner
            tone="warning"
            title={t("goneTitle")}
            actions={
              <>
                <Button size="sm" icon={FolderSearch} onClick={() => void openRepair(repoId)}>
                  {t("repair.moved")}
                </Button>
                <Button size="sm" icon={Trash2} onClick={() => void prune(repoId)}>
                  {t("prune.forget")}
                </Button>
              </>
            }
          >
            {t("goneHelp")}
          </Banner>
        )}
        <div className="flex flex-col gap-4 px-pad py-3">
          <Facts>
            <Fact name={t("folder")}>
              <code className="select-text break-all">{path}</code>
            </Fact>
            {!isBare && (
              <Fact name={t("branch")}>
                {branch ? (
                  <button
                    type="button"
                    className="break-all text-left hover:underline"
                    onClick={() => navigate("branches", { name: `refs/heads/${branch}` }, repoId)}
                  >
                    {branch}
                  </button>
                ) : (
                  <span className="text-muted">{t("detached")}</span>
                )}
              </Fact>
            )}
            {head && (
              <Fact name={t("commit")}>
                <button
                  type="button"
                  className="hover:underline"
                  title={t("showCommit")}
                  onClick={() => openCommit(repoId, head)}
                >
                  <Sha value={head} />
                </button>
              </Fact>
            )}
            {lockReason !== null && <Fact name={t("lock.reason")}>{lockReason || t("lock.noReason")}</Fact>}
          </Facts>
          {!isBare && !isGone && <Content repoId={repoId} worktree={worktree} />}
        </div>
      </div>
    </>
  );
}

function Content({ repoId, worktree }: { repoId: RepoId; worktree: Worktree }) {
  const { t } = useTranslation("worktrees");
  const { data, error, refetch } = useWorktreeContent(repoId, worktree);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows count={3} />;
  const { changed, untracked, ignored, onlyHere } = data;
  return (
    <div>
      {changed.length + untracked.length === 0 && <p className="text-muted">{t("clean")}</p>}
      {onlyHere > 0 && <p className="mb-3 text-conflict">{t("onlyHere", { count: onlyHere })}</p>}
      <PathList title={t("content.changed", { count: changed.length })} paths={changed} />
      <PathList title={t("content.untracked", { count: untracked.length })} paths={untracked} />
      <PathList title={t("content.ignored", { count: ignored.length })} paths={ignored} />
    </div>
  );
}
