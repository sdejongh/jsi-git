import i18n from "i18next";
import type { LocalChanges } from "@/bindings/LocalChanges";
import type { SwitchTarget } from "@/bindings/SwitchTarget";
import { chooseAction, PathList } from "@/components/ChoiceDialog";
import { formatCommand } from "@/components/CommandPreview";
import { toast } from "@/components/Toast";
import { switchBranch } from "@/ipc/branch";
import type { Branch, RepoId } from "@/ipc/types";
import { runOperation, showConflicts } from "./actions";
import { undoOperation } from "./undo";

function commandOf(target: SwitchTarget, changes: LocalChanges): string {
  const flag = changes === "merge" ? "--merge" : changes === "discard" ? "--discard-changes" : null;
  switch (target.type) {
    case "branch":
      return formatCommand("switch", flag, target.name);
    case "newBranch":
      return formatCommand("switch", flag, target.track && "--track", "--create", target.name, target.start);
    case "detached":
      return formatCommand("switch", flag, "--detach", target.revision);
    case "orphan":
      return formatCommand("switch", "--orphan", target.name);
  }
}

/**
 * Checks out something else. When local changes are in the way, asks what to do with them and tries again.
 * `name` is how the user knows the target.
 */
export async function switchTo(
  repoId: RepoId,
  target: SwitchTarget,
  name: string,
  changes: LocalChanges = "keep",
): Promise<void> {
  const t = i18n.getFixedT(null, "shell");
  const outcome = await runOperation({
    repoId,
    title: t("branch.switching", { name }),
    command: commandOf(target, changes),
    run: (opId) => switchBranch(repoId, target, changes, opId),
    refresh: ["status", "refs", "stash", "operation"],
  });
  if (!outcome) return;
  if (outcome.type === "blocked") {
    const { files, untracked } = outcome;
    const choice = await chooseAction<LocalChanges>({
      title: t("branch.blocked.title", { name }),
      description: t("branch.blocked.help"),
      choices: [
        {
          value: "stashAndReapply",
          label: t("branch.blocked.reapply"),
          help: t("branch.blocked.reapplyHelp", { name }),
        },
        { value: "stash", label: t("branch.blocked.stash"), help: t("branch.blocked.stashHelp") },
        {
          value: "discard",
          label: t("branch.blocked.discard"),
          help: t("branch.blocked.discardHelp"),
          danger: true,
        },
      ],
      children: (
        <>
          <PathList title={t("branch.blocked.files")} paths={files} />
          <PathList title={t("branch.blocked.untracked")} paths={untracked} />
        </>
      ),
    });
    if (choice) await switchTo(repoId, target, name, choice);
    return;
  }
  const { stash, conflicts, notRestored } = outcome;
  if (conflicts.length > 0) {
    toast({
      tone: "danger",
      title: t("branch.switchedWithConflicts", { name }),
      description: t("branch.conflictsHelp", { count: conflicts.length }),
      onUndo: () => void undoOperation(repoId),
    });
    showConflicts(repoId);
    return;
  }
  toast({
    tone: notRestored.length > 0 ? "info" : "success",
    title: t("branch.switched", { name }),
    description:
      notRestored.length > 0
        ? t("branch.notRestored", { count: notRestored.length })
        : stash
          ? t("branch.stashed")
          : undefined,
    onUndo: changes === "discard" ? () => void undoOperation(repoId) : undefined,
  });
}

/** Switches to a local branch, or creates the local branch that follows a remote one. */
export function switchToBranch(repoId: RepoId, branch: Branch, all: readonly Branch[]): Promise<void> {
  const { shortName, remote, fullName } = branch;
  const isLocal = remote === null || all.some((item) => item.remote === null && item.name === shortName);
  return switchTo(
    repoId,
    isLocal
      ? { type: "branch", name: shortName }
      : { type: "newBranch", name: shortName, start: fullName, track: true },
    shortName,
  );
}
