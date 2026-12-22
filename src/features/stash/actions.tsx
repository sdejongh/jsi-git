import i18n from "i18next";
import type { StashApplyOutcome } from "@/bindings/StashApplyOutcome";
import type { StashPushOptions } from "@/bindings/StashPushOptions";
import type { StashRef } from "@/bindings/StashRef";
import { chooseAction, confirmDestructive, formatCommand, openDialog, PathList, toast } from "@/components";
import { navigate, runOperation, showConflicts, undoOperation } from "@/extensions";
import { undoOperations } from "@/extensions/undo";
import { listStashes } from "@/ipc/branch";
import {
  applyStash,
  branchFromStash,
  clearStashes,
  dropStash,
  popStash,
  pushStash,
  renameStash,
  restoreFrom,
} from "@/ipc/stash";
import type { RepoId, Scope, StashEntry } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { BranchFromStashDialog } from "./BranchFromStashDialog";
import { CreateStashDialog } from "./CreateStashDialog";
import { type StashedFile, sourcesOf, titleOf } from "./model";
import { RenameStashDialog } from "./RenameStashDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`stash:${key}`, values);
const refresh: Scope[] = ["status", "stash", "refs"];
export const refOf = ({ index, oid }: StashEntry): StashRef => ({ index, oid });
export const stashName = ({ index }: StashRef) => `stash@{${index}}`;

export const openCreate = (repoId: RepoId, paths?: readonly string[]) =>
  openDialog(<CreateStashDialog repoId={repoId} paths={paths} />);
export const openRename = (repoId: RepoId, stash: StashEntry) =>
  openDialog(<RenameStashDialog repoId={repoId} stash={stash} />);
export const openBranch = (repoId: RepoId, stash: StashEntry) =>
  openDialog(<BranchFromStashDialog repoId={repoId} stash={stash} />);

export function createCommand({ message, paths, ...options }: StashPushOptions): string {
  return formatCommand(
    "stash",
    "push",
    options.stagedOnly && "--staged",
    options.keepIndex && "--keep-index",
    options.includeIgnored ? "--all" : options.includeUntracked && "--include-untracked",
    message && `--message=${message}`,
    ...(paths?.length ? ["--", ...paths] : []),
  );
}

export async function create(repoId: RepoId, options: StashPushOptions): Promise<StashRef | undefined> {
  const made = await runOperation({
    repoId,
    title: text("create.running"),
    command: createCommand(options),
    run: (opId) => pushStash(repoId, opId, options),
    refresh,
  });
  if (made === undefined) return undefined;
  if (made === null) {
    toast({ title: text("create.nothing") });
    return undefined;
  }
  const undo = async () => {
    const entry = (await listStashes(repoId)).find((item) => item.oid === made.oid);
    if (entry) await apply(repoId, entry, { drop: true, restoreIndex: true });
  };
  toast({
    tone: "success",
    title: text("create.done"),
    // With --keep-index the files still have a part of the changes, and git would not put it back over them.
    onUndo: options.keepIndex ? undefined : () => void undo(),
    action: {
      label: text("create.show"),
      onSelect: () => navigate("stashes", { sha: made.oid }, repoId),
    },
  });
  return made;
}

/** After another stash was made, the position of the first one is no longer the same. */
async function current(repoId: RepoId, stash: StashRef): Promise<StashRef> {
  const entry = (await listStashes(repoId)).find((item) => item.oid === stash.oid);
  return entry ? refOf(entry) : stash;
}

async function finish(
  repoId: RepoId,
  outcome: StashApplyOutcome,
  done: string,
  retry: () => Promise<unknown>,
): Promise<void> {
  const onUndo = () => void undoOperation(repoId);
  if (outcome.type === "applied") {
    toast({ tone: "success", title: done, onUndo });
    return;
  }
  if (outcome.type === "conflicts") {
    toast({
      tone: "danger",
      title: text("apply.conflicts", { count: outcome.files.length }),
      description: text("apply.conflictsHelp"),
      onUndo,
    });
    showConflicts(repoId);
    return;
  }
  const choice = await chooseAction({
    title: text("blocked.title"),
    description: text("blocked.help"),
    choices: [{ value: "stash", label: text("blocked.stash"), help: text("blocked.stashHelp") }],
    children: <PathList title={text("blocked.files")} paths={outcome.files} />,
  });
  if (choice && (await create(repoId, { includeUntracked: true, message: text("blocked.message") }))) {
    await retry();
  }
}

/** `drop` also deletes the stash once its changes are back. */
export async function apply(
  repoId: RepoId,
  stash: StashEntry,
  { drop = false, restoreIndex = false } = {},
): Promise<void> {
  const ref = await current(repoId, refOf(stash));
  const outcome = await runOperation({
    repoId,
    title: text("apply.running"),
    command: formatCommand("stash", drop ? "pop" : "apply", restoreIndex && "--index", stashName(ref)),
    run: (opId) => (drop ? popStash : applyStash)(repoId, opId, ref, restoreIndex),
    refresh,
  });
  if (!outcome) return;
  await finish(repoId, outcome, text(drop ? "apply.popped" : "apply.done"), () =>
    apply(repoId, stash, { drop, restoreIndex }),
  );
}

export async function branch(repoId: RepoId, stash: StashEntry, name: string): Promise<void> {
  const ref = await current(repoId, refOf(stash));
  const outcome = await runOperation({
    repoId,
    title: text("branch.running", { name }),
    command: formatCommand("stash", "branch", name, stashName(ref)),
    run: (opId) => branchFromStash(repoId, opId, ref, name),
    refresh,
  });
  if (outcome) {
    await finish(repoId, outcome, text("branch.done", { name }), () => branch(repoId, stash, name));
  }
}

export async function drop(repoId: RepoId, stash: StashEntry): Promise<void> {
  const command = formatCommand("stash", "drop", stashName(stash));
  const name = titleOf(stash).text;
  // Undo brings it back, so this question is off unless someone wants it.
  if (
    useSettings.getState().confirmations.dropStash &&
    !(await confirmDestructive({
      title: text("drop.title"),
      description: text("drop.help"),
      losses: [{ key: stash.oid, label: name }],
      lossesTitle: text("drop.list"),
      confirmLabel: text("drop.confirm"),
      command,
    }))
  ) {
    return;
  }
  await runOperation({
    repoId,
    title: text("drop.running"),
    command,
    run: () => dropStash(repoId, refOf(stash)),
    success: text("drop.done", { name }),
    undoable: true,
    refresh,
  });
}

export async function clear(repoId: RepoId): Promise<void> {
  const command = formatCommand("stash", "clear");
  const stashes = await listStashes(repoId);
  if (
    useSettings.getState().confirmations.dropStash &&
    !(await confirmDestructive({
      title: text("clear.title", { count: stashes.length }),
      description: text("drop.help"),
      losses: stashes.map((stash) => ({ key: stash.oid, label: titleOf(stash).text })),
      lossesTitle: text("drop.list"),
      confirmLabel: text("clear.confirm"),
      command,
    }))
  ) {
    return;
  }
  await runOperation({
    repoId,
    title: text("clear.running"),
    command,
    run: () => clearStashes(repoId),
    success: (dropped) => text("clear.done", { count: dropped.length }),
    undoable: true,
    refresh,
  });
}

export async function rename(repoId: RepoId, stash: StashEntry, message: string): Promise<void> {
  const renamed = await runOperation({
    repoId,
    title: text("rename.running"),
    command: formatCommand("stash", "store", `--message=${message}`, stash.oid.slice(0, 8)),
    run: () => renameStash(repoId, refOf(stash), message),
    success: text(stash.index === 0 ? "rename.done" : "rename.doneMoved"),
    undoable: true,
    refresh,
  });
  if (renamed) navigate("stashes", { sha: renamed.oid }, repoId);
}

/** Takes whole files out of a stash, which stays as it is. */
export async function applyFiles(
  repoId: RepoId,
  files: readonly StashedFile[],
  chosen: ReadonlySet<string>,
): Promise<void> {
  const sources = [...sourcesOf(files, chosen)];
  if (sources.length === 0) return;
  let steps = 0;
  const done = await runOperation({
    repoId,
    title: text("files.running", { count: chosen.size }),
    command: sources
      .map(([source, paths]) =>
        formatCommand("restore", `--source=${source.slice(0, 8)}`, "--worktree", "--", ...paths),
      )
      .join("\n"),
    run: async (opId) => {
      for (const [source, paths] of sources) {
        await restoreFrom(repoId, `${opId}-${steps}`, source, paths);
        steps++;
      }
      return true;
    },
    refresh,
  });
  if (!done && steps === 0) return;
  const count = sources.slice(0, steps).reduce((sum, [, paths]) => sum + paths.length, 0);
  toast({
    tone: "success",
    title: text("files.done", { count }),
    onUndo: () => void undoOperations(repoId, steps),
  });
}
