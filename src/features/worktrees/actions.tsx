import i18n from "i18next";
import type { AddWorktreeOptions } from "@/bindings/AddWorktreeOptions";
import type { Worktree } from "@/bindings/Worktree";
import type { WorktreeCheckout } from "@/bindings/WorktreeCheckout";
import { confirmDestructive, formatCommand, hasLosses, lossesOf, openDialog, toast } from "@/components";
import { guard, navigate, runOperation } from "@/extensions";
import { openFolder, repositoryAt } from "@/extensions/openFolder";
import { forgetRepository, relocateRepository } from "@/ipc/repo";
import type { RepoId, Scope } from "@/ipc/types";
import {
  addWorktree,
  getWorktreeContent,
  listWorktrees,
  lockWorktree,
  moveWorktree,
  pruneWorktrees,
  removeWorktree,
  repairWorktrees,
  unlockWorktree,
} from "@/ipc/worktree";
import { explainVersion } from "@/sequencer/version";
import { useWorkspace } from "@/stores/workspace";
import { type AddForm, AddWorktreeDialog } from "./AddWorktreeDialog";
import { LockDialog } from "./LockDialog";
import { MoveDialog } from "./MoveDialog";
import { nameOf, needsForce } from "./model";
import { RepairDialog } from "./RepairDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`worktrees:${key}`, values);
const refresh: Scope[] = ["refs"];

export const openAdd = (repoId: RepoId, initial?: Partial<AddForm>) =>
  openDialog(<AddWorktreeDialog repoId={repoId} initial={initial} />);
export const openMove = (repoId: RepoId, worktree: Worktree) =>
  openDialog(<MoveDialog repoId={repoId} worktree={worktree} />);
export const openLock = (repoId: RepoId, worktree: Worktree) =>
  openDialog(<LockDialog repoId={repoId} worktree={worktree} />);
export const openRepair = (repoId: RepoId) => openDialog(<RepairDialog repoId={repoId} />);

export function addCommand(path: string, checkout: WorktreeCheckout, options: AddWorktreeOptions): string {
  const branch = "name" in checkout ? checkout.name || "…" : null;
  return formatCommand(
    "worktree",
    "add",
    options.force && "--force",
    options.noCheckout && "--no-checkout",
    options.lock && "--lock",
    options.lock && options.lockReason && `--reason=${options.lockReason}`,
    checkout.type === "detached" && "--detach",
    checkout.type === "orphan" && "--orphan",
    ...(checkout.type === "newBranch" || checkout.type === "orphan" ? ["-b", branch] : []),
    path || "…",
    checkout.type === "branch" && branch,
    checkout.type === "newBranch" && checkout.start?.replace(/^refs\/(heads|tags|remotes)\//, ""),
    checkout.type === "detached" && checkout.revision?.replace(/^refs\/(heads|tags|remotes)\//, ""),
  );
}

export async function add(
  repoId: RepoId,
  path: string,
  checkout: WorktreeCheckout,
  options: AddWorktreeOptions,
  opens: boolean,
): Promise<boolean> {
  const done = await runOperation({
    repoId,
    title: text("add.running"),
    command: addCommand(path, checkout, options),
    run: async (opId) => {
      await addWorktree(repoId, opId, path, checkout, options);
      return true;
    },
    onError: explainVersion,
    refresh,
  });
  if (!done) return false;
  toast({
    tone: "success",
    title: text("add.done", { name: nameOf({ path }) }),
    action: opens ? undefined : { label: text("open"), onSelect: () => void openFolder(path) },
  });
  if (opens) await openFolder(path);
  else navigate("worktrees", { path }, repoId);
  return true;
}

/** Asks only when something would be lost. What is clean can be made again, so Undo does that. */
export const remove = (repoId: RepoId, worktree: Worktree): Promise<void> =>
  guard(repoId, async () => {
    const { path, lockReason, head, branch } = worktree;
    const name = nameOf(worktree);
    if (worktree.isMain || worktree.isCurrent) {
      toast({ title: text(worktree.isMain ? "remove.main" : "remove.current") });
      return;
    }
    // Its folder is gone: there is nothing left to delete but what git remembers.
    if (worktree.prunableReason !== null) return prune(repoId);
    const content = await getWorktreeContent(repoId, path);
    const isLocked = lockReason !== null;
    const force = needsForce(content);
    const command = formatCommand("worktree", "remove", force && "--force", isLocked && "--force", path);
    const asks = hasLosses(content) || isLocked;
    if (asks) {
      const confirmed = await confirmDestructive({
        title: text("remove.title", { name }),
        description: [
          text("remove.help"),
          branch !== null && text("remove.branchStays", { name: branch }),
          isLocked &&
            (lockReason ? text("remove.lockedWith", { reason: lockReason }) : text("remove.locked")),
        ]
          .filter(Boolean)
          .join(" "),
        losses: lossesOf(content),
        lossesTitle: text("remove.losses"),
        confirmLabel: text("remove.confirm"),
        command,
      });
      if (!confirmed) return;
    }
    const tab = repositoryAt(path);
    if (tab) useWorkspace.getState().closeTab(tab.id);
    const removed = await runOperation({
      repoId,
      title: text("remove.running", { name }),
      command,
      run: async (opId) => {
        await removeWorktree(repoId, opId, path, { force, locked: isLocked }, asks);
        return true;
      },
      refresh,
    });
    if (!removed) return;
    if (tab) await forgetRepository(tab.id);
    const checkout: WorktreeCheckout | null = branch
      ? { type: "branch", name: branch }
      : head
        ? { type: "detached", revision: head }
        : null;
    toast({
      tone: "success",
      title: text("remove.done", { name }),
      onUndo: asks || !checkout ? undefined : () => void add(repoId, path, checkout, {}, false),
    });
  });

export async function move(
  repoId: RepoId,
  worktree: Worktree,
  newPath: string,
  force: boolean,
): Promise<boolean> {
  const { path } = worktree;
  const before = await listWorktrees(repoId);
  const tab = repositoryAt(path);
  if (tab) useWorkspace.getState().closeTab(tab.id);
  const moved = await runOperation({
    repoId,
    title: text("move.running", { name: nameOf(worktree) }),
    command: formatCommand("worktree", "move", force && "--force", force && "--force", path, newPath),
    run: async (opId) => {
      await moveWorktree(repoId, opId, path, newPath, force);
      return true;
    },
    refresh,
  });
  if (!moved) return false;
  // Git puts it inside the folder when there was one of that name.
  const known = new Set(before.map((item) => item.path));
  const now = (await listWorktrees(repoId)).find((item) => !known.has(item.path))?.path ?? newPath;
  if (tab) await relocateRepository(tab.id, now);
  navigate("worktrees", { path: now }, repoId);
  toast({
    tone: "success",
    title: text("move.done", { path: now }),
    onUndo: () => void move(repoId, { ...worktree, path: now }, path, force),
  });
  return true;
}

export const lock = (repoId: RepoId, worktree: Worktree, reason: string) =>
  runOperation({
    repoId,
    title: text("lock.running"),
    command: formatCommand("worktree", "lock", reason && `--reason=${reason}`, worktree.path),
    run: () => lockWorktree(repoId, worktree.path, reason || null),
    success: text("lock.done", { name: nameOf(worktree) }),
    refresh,
  });

export const unlock = (repoId: RepoId, worktree: Worktree) =>
  runOperation({
    repoId,
    title: text("lock.unlocking"),
    command: formatCommand("worktree", "unlock", worktree.path),
    run: () => unlockWorktree(repoId, worktree.path),
    success: text("lock.unlocked", { name: nameOf(worktree) }),
    refresh,
  });

/** Forgets the worktrees whose folder is gone, after saying which. */
export const prune = (repoId: RepoId): Promise<void> =>
  guard(repoId, async () => {
    const [found, all] = await Promise.all([pruneWorktrees(repoId, true, false), listWorktrees(repoId)]);
    if (found.length === 0) {
      toast({ title: text("prune.nothing") });
      return;
    }
    const gone = all.filter((worktree) => worktree.prunableReason !== null);
    const command = formatCommand("worktree", "prune");
    const confirmed = await confirmDestructive({
      title: text("prune.title", { count: found.length }),
      description: text("prune.help"),
      losses:
        gone.length > 0
          ? gone.map(({ path, branch, head }) => ({
              key: path,
              label: <span className="break-all font-mono text-sm">{path}</span>,
              detail: branch ?? head?.slice(0, 8),
            }))
          : found.map((line) => ({ key: line, label: line })),
      lossesTitle: text("prune.list"),
      confirmLabel: text("prune.confirm"),
      command,
    });
    if (!confirmed) return;
    await runOperation({
      repoId,
      title: text("prune.running"),
      command,
      run: () => pruneWorktrees(repoId, false, true),
      success: text("prune.done", { count: found.length }),
      refresh,
    });
  });

/** Without a path, tells the worktrees where the main folder is now. */
export const repair = (repoId: RepoId, path: string | null) =>
  runOperation({
    repoId,
    title: text("repair.running"),
    command: formatCommand("worktree", "repair", path),
    run: async (opId) => {
      await repairWorktrees(repoId, opId, path === null ? [] : [path]);
      return true;
    },
    success: text("repair.done"),
    refresh,
  });
