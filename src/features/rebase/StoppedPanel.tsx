import { FilePen, PencilLine, Plus, Scissors } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { RebaseState } from "@/bindings/RebaseState";
import { Button, formatCommand } from "@/components";
import { hasCommand, navigate, runCommand, runOperation } from "@/extensions";
import { guard } from "@/extensions/actions";
import { createCommit } from "@/ipc/commit";
import { useCommit } from "@/ipc/history";
import { stagePaths } from "@/ipc/stage";
import { useStatus } from "@/ipc/status";
import type { Repository } from "@/ipc/types";
import { everything } from "@/sequencer/run";
import { SplitPanel } from "./SplitPanel";
import { currentSplit, startSplit, useSplits } from "./split";

const amendCommand = "commit.amend";

/** What can be done with the commit where the rebase stopped, before going on. */
export function StoppedPanel({ repo, state }: { repo: Repository; state: RebaseState }) {
  const { t } = useTranslation("rebase");
  const isEdit = state.reason === "edit";
  const detail = useCommit(repo.id, isEdit ? "HEAD" : null).data;
  const split = currentSplit(
    useSplits((store) => store.splits[repo.id]),
    repo,
    state,
  );
  // Files that git does not follow can be there by chance: they are added from the changes.
  const tracked = (useStatus(repo.id).data?.files ?? [])
    .filter(({ kind, unstaged, staged }) => kind === "tracked" && (unstaged !== null || staged !== null))
    .flatMap(({ path, originalPath }) => (originalPath ? [originalPath, path] : [path]));
  if (!isEdit && state.reason !== "break") return null;
  if (split) return <SplitPanel key={split.oid} repo={repo} split={split} />;

  const amend = () =>
    runOperation({
      repoId: repo.id,
      title: t("stopped.amending"),
      command: formatCommand("commit", "--amend", "--all", "--no-edit"),
      run: async (opId) => {
        await stagePaths(repo.id, tracked);
        return createCommit(repo.id, { amend: true }, opId);
      },
      success: t("stopped.amended"),
      undoable: true,
      untilPushed: true,
      refresh: everything,
    });
  const show = (
    <Button size="sm" icon={FilePen} onClick={() => navigate("changes", {}, repo.id)}>
      {t("stopped.showChanges", { count: repo.changes })}
    </Button>
  );
  if (!isEdit) return <div className="mt-2">{show}</div>;
  return (
    <div className="mt-2.5 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {tracked.length > 0 && (
          <Button size="sm" variant="primary" icon={Plus} onClick={() => void amend()}>
            {t("stopped.amend")}
          </Button>
        )}
        {show}
        {hasCommand(amendCommand) && (
          <Button size="sm" icon={PencilLine} onClick={() => void runCommand(amendCommand, repo.id)}>
            {t("stopped.message")}
          </Button>
        )}
        {detail && detail.commit.parents.length === 1 && (
          <Button
            size="sm"
            icon={Scissors}
            onClick={() => void guard(repo.id, () => startSplit(repo.id, state, detail))}
          >
            {t("split.start")}
          </Button>
        )}
      </div>
      <p className="text-pretty text-muted text-sm">{t("stopped.goOn")}</p>
    </div>
  );
}
