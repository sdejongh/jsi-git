import { ArrowDownToLine, ArrowUpFromLine, CircleCheckBig, FolderOpen, SquarePen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, EmptyState } from "@/components";
import { runCommand, Slot } from "@/extensions";
import { guard } from "@/extensions/actions";
import { openInFileManager } from "@/ipc/app";
import { openInEditor } from "@/ipc/file";
import { useRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";

/** Nothing to commit: says so with a smile, and puts the next useful action forward. */
export function CleanState({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("changes");
  const repo = useRepository(repoId);
  if (!repo) return null;
  const { ahead, behind, upstream, branch } = repo;
  const next =
    behind > 0 ? "pull" : branch !== null && upstream === null ? "publish" : ahead > 0 ? "push" : "none";
  const count = next === "pull" ? behind : ahead;
  return (
    <EmptyState
      icon={CircleCheckBig}
      title={t("clean.title")}
      description={t(`clean.${next}Help`, { count, branch })}
      guidance={t("clean.guidance")}
      actions={
        <>
          {next !== "none" && (
            <Button
              variant="primary"
              icon={next === "pull" ? ArrowDownToLine : ArrowUpFromLine}
              onClick={() => void runCommand(next === "pull" ? "shell.pull" : "shell.push")}
            >
              {t(`clean.${next}`, { count })}
            </Button>
          )}
          <Button icon={SquarePen} onClick={() => void guard(repoId, () => openInEditor(repoId, null))}>
            {t("clean.editor")}
          </Button>
          <Button icon={FolderOpen} onClick={() => void guard(repoId, () => openInFileManager(repoId))}>
            {t("clean.folder")}
          </Button>
          <Slot name="changes.clean" repoId={repoId} />
        </>
      }
    />
  );
}
