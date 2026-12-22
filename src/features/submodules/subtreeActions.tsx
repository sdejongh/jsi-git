import i18n from "i18next";
import type { SubtreeOptions } from "@/bindings/SubtreeOptions";
import { formatCommand, openDialog, toast } from "@/components";
import { navigate, runOperation, showConflicts } from "@/extensions";
import type { GitError } from "@/ipc/errors";
import {
  addSubtree,
  mergeSubtree,
  pullSubtree,
  pushSubtree,
  type SubtreeSource,
  splitSubtree,
} from "@/ipc/subtree";
import type { RepoId, Scope } from "@/ipc/types";
import { explainVersion } from "@/sequencer/version";
import { subtreeKey } from "./model";
import { type SubtreeAction, SubtreeDialog, type SubtreeForm } from "./SubtreeDialog";
import { rememberSource } from "./sources";

const text = (key: string, values: Record<string, unknown> = {}) =>
  i18n.t(`submodules:subtree.${key}`, values);
const refresh: Scope[] = ["status", "refs", "operation"];

export const openSubtree = (repoId: RepoId, action: SubtreeAction, initial?: Partial<SubtreeForm>) =>
  openDialog(<SubtreeDialog repoId={repoId} action={action} initial={initial} />);

export function subtreeCommand(action: SubtreeAction, form: SubtreeForm): string {
  const joins = action === "add" || action === "pull" || action === "merge";
  return formatCommand(
    "subtree",
    action,
    `--prefix=${form.prefix || "…"}`,
    joins && form.squash && "--squash",
    joins && form.message && `--message=${form.message}`,
    action === "split" && form.branch && `--branch=${form.branch}`,
    ...(action === "merge"
      ? [form.commit || "…"]
      : action === "split"
        ? []
        : [form.repository || "…", form.reference || "…"]),
  );
}

/** Runs the action of the dialog. False when it failed, so that it can be asked again. */
export async function runSubtree(repoId: RepoId, action: SubtreeAction, form: SubtreeForm): Promise<boolean> {
  const { prefix, repository, reference, commit, branch, squash, message } = form;
  const source: SubtreeSource = { prefix, repository, reference };
  const options: SubtreeOptions = { squash, ...(message && { message }) };
  let hasConflicts = false;
  const result = await runOperation({
    repoId,
    title: text(`${action}.running`, { prefix }),
    command: subtreeCommand(action, form),
    run: async (opId): Promise<string> => {
      if (action === "split") return splitSubtree(repoId, opId, prefix, branch || null);
      if (action === "push") await pushSubtree(repoId, opId, prefix, repository, reference);
      else if (action === "merge") await mergeSubtree(repoId, opId, prefix, commit, options);
      else await (action === "add" ? addSubtree : pullSubtree)(repoId, opId, source, options);
      return "";
    },
    success: action === "split" ? undefined : text(`${action}.done`, { prefix }),
    undoable: action !== "push" && action !== "split",
    onError: (error: GitError) => {
      hasConflicts = error.kind === "conflict";
      return explainVersion(error);
    },
    refresh,
  });
  if (hasConflicts) showConflicts(repoId);
  if (result === undefined) return hasConflicts;
  if (action === "add" || action === "pull" || action === "push") rememberSource(repoId, source);
  if (action === "add") navigate("submodules", { key: subtreeKey(prefix) }, repoId);
  if (action === "split") {
    toast({
      tone: "success",
      title: branch ? text("split.done", { branch }) : text("split.doneCommit", { sha: result.slice(0, 8) }),
      action: {
        label: text("split.show"),
        onSelect: () => navigate("history", { sha: result }, repoId),
      },
    });
  }
  return true;
}
