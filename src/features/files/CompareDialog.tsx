import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { RepoPath } from "@/bindings/RepoPath";
import { CommandPreview, Dialog, displayPath, formatCommand, useDialogHandle } from "@/components";
import { RevisionPicker, revisionName } from "@/components/code";
import { RevisionDiff } from "@/components/files";
import type { RepoId } from "@/ipc/types";

/** One file between another version and the one shown: a revision, or the working tree. */
export function CompareDialog({
  repoId,
  revision,
  path,
}: {
  repoId: RepoId;
  revision: string | null;
  path: RepoPath;
}) {
  const { t } = useTranslation("files");
  const { open, close } = useDialogHandle();
  const [other, setOther] = useState(revision === null ? "HEAD" : `${revision}~1`);
  const target: DiffTarget =
    revision === null
      ? { type: "worktree", revision: other }
      : { type: "revisions", from: other, to: revision };
  const command = formatCommand("diff", other, revision, "--", displayPath(path));
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("compare.title", { path: displayPath(path) })}
      size="xl"
      flush
    >
      <div className="flex h-[65vh] flex-col border-line border-t">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-line border-b px-pad py-2 compact:py-1">
          <span className="text-muted text-sm">{t("compare.from")}</span>
          <RevisionPicker
            repoId={repoId}
            value={other}
            onChange={(next) => next && setOther(next)}
            label={t("compare.from")}
          />
          <span className="text-muted text-sm">{t("compare.to")}</span>
          <span className="font-medium text-sm">
            {revision === null ? t("compare.worktree") : revisionName(revision)}
          </span>
          <CommandPreview command={command} className="ml-auto max-w-full" />
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          <RevisionDiff key={`${other}${path}`} repoId={repoId} file={{ target, path, originalPath: null }} />
        </div>
      </div>
    </Dialog>
  );
}
