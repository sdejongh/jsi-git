import i18n from "i18next";
import type { DeleteBranchOutcome } from "@/bindings/DeleteBranchOutcome";
import type { PushRef } from "@/bindings/PushRef";
import { confirmDestructive, formatCommand, openDialog, retireUndo, toast } from "@/components";
import { shortRef } from "@/components/refs";
import { runOperation, switchToBranch } from "@/extensions";
import { accepted, pushCommand } from "@/extensions/push";
import { undoOperation, undoOperations } from "@/extensions/undo";
import {
  compareBranches,
  createBranch,
  deleteBranch,
  listBranches,
  renameBranch,
  setUpstream,
  toBranches,
} from "@/ipc/branch";
import { pushRefs } from "@/ipc/remote";
import type { Branch, RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { CompareDialog } from "./CompareDialog";
import { CreateBranchDialog } from "./CreateBranchDialog";
import { DeleteMergedDialog } from "./DeleteMergedDialog";
import { canFastForward, keptBecause, mainBranch } from "./model";
import { RenameBranchDialog } from "./RenameBranchDialog";
import { UpstreamDialog } from "./UpstreamDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`branches:${key}`, values);

export const readBranches = async (repoId: RepoId): Promise<Branch[]> =>
  toBranches(await listBranches(repoId));

export const openCreate = (repoId: RepoId, start?: string) =>
  openDialog(<CreateBranchDialog repoId={repoId} start={start} />);
export const openRename = (repoId: RepoId, branch: Branch) =>
  openDialog(<RenameBranchDialog repoId={repoId} branch={branch} />);
export const openUpstream = (repoId: RepoId, branch: Branch) =>
  openDialog(<UpstreamDialog repoId={repoId} branch={branch} />);
export const openCompare = (repoId: RepoId, left?: string, right?: string) =>
  openDialog(<CompareDialog repoId={repoId} left={left} right={right} />);
export const openDeleteMerged = (repoId: RepoId) => openDialog(<DeleteMergedDialog repoId={repoId} />);

export async function goTo(repoId: RepoId, branch: Branch): Promise<void> {
  if (!branch.current) await switchToBranch(repoId, branch, await readBranches(repoId));
}

/* ------------------------------------------------------------------ delete */

type NotMerged = DeleteBranchOutcome & { type: "notMerged" };

/** Says which commits would have no name left. */
function confirmUnmerged(refused: { branch: Branch; outcome: NotMerged }[]): Promise<boolean> {
  const [first] = refused;
  const only = refused.length === 1 ? first : undefined;
  const losses = only
    ? only.outcome.commits.map(({ oid, subject }) => ({ key: oid, label: subject, detail: oid.slice(0, 8) }))
    : refused.map(({ branch, outcome }) => ({
        key: branch.fullName,
        label: branch.name,
        detail: text("commits", { count: outcome.onlyHere }),
      }));
  const count = refused.reduce((sum, { outcome }) => sum + outcome.onlyHere, 0);
  return confirmDestructive({
    title: only
      ? text("delete.unmergedTitle", { name: only.branch.name })
      : text("delete.unmergedTitleMany", { count: refused.length }),
    description: text("delete.unmergedHelp", { count }),
    losses,
    lossesTitle: only
      ? text("delete.unmergedCommits", { count: only.outcome.total })
      : text("delete.unmergedBranches"),
    confirmLabel: only ? text("delete.anyway") : text("delete.anywayMany", { count: refused.length }),
    command: formatCommand("branch", "-D", ...refused.map(({ branch }) => branch.name)),
  });
}

/**
 * Deletes local branches. It can be undone, so it only asks about commits that are nowhere else. Resolves
 * with the names of those deleted.
 */
export async function deleteBranches(repoId: RepoId, branches: readonly Branch[]): Promise<string[]> {
  const wanted = branches.filter((branch) => branch.remote === null && keptBecause(branch) === null);
  const kept = branches.filter((branch) => branch.remote === null && keptBecause(branch) !== null);
  if (wanted.length === 0) {
    const [first] = kept;
    if (first) {
      toast({
        title: text(`delete.kept.${keptBecause(first)}`, { name: first.name }),
        description: text(`delete.kept.${keptBecause(first)}Help`, { path: first.worktree }),
      });
    }
    return [];
  }
  retireUndo();
  const names = wanted.map((branch) => branch.name);
  if (useSettings.getState().confirmations.deleteBranch) {
    const confirmed = await confirmDestructive({
      title: text("delete.title", { count: names.length, name: names[0] }),
      description: text("delete.help"),
      losses: wanted.map(({ fullName, name, tip }) => ({ key: fullName, label: name, detail: tip.subject })),
      lossesTitle: text("delete.list"),
      confirmLabel: text("delete.confirm", { count: names.length }),
      command: formatCommand("branch", "--delete", ...names),
    });
    if (!confirmed) return [];
  }
  const deleted: string[] = [];
  const refused: { branch: Branch; outcome: NotMerged }[] = [];
  const attempt = (targets: readonly Branch[], isForced: boolean) =>
    runOperation({
      repoId,
      title: text("delete.running", { count: targets.length, name: targets[0]?.name }),
      command: formatCommand("branch", isForced ? "-D" : "--delete", ...targets.map((branch) => branch.name)),
      run: async () => {
        for (const branch of targets) {
          let outcome = await deleteBranch(repoId, branch.name, isForced);
          // Not merged, but its commits are in another branch or tag: nothing is lost.
          if (outcome.type === "notMerged" && outcome.onlyHere === 0) {
            outcome = await deleteBranch(repoId, branch.name, true);
          }
          if (outcome.type === "deleted") deleted.push(branch.name);
          else refused.push({ branch, outcome });
        }
      },
    });
  await attempt(wanted, false);
  if (refused.length > 0) {
    const asked = [...refused];
    if (await confirmUnmerged(asked))
      await attempt(
        asked.map((item) => item.branch),
        true,
      );
  }
  if (deleted.length > 0) {
    toast({
      tone: "success",
      title: text("delete.done", { count: deleted.length, name: deleted[0] }),
      description: kept.length > 0 ? text("delete.keptSome", { count: kept.length }) : undefined,
      onUndo: () => void undoOperations(repoId, deleted.length),
    });
  }
  return deleted;
}

/** Commits of a remote branch that neither the main branch nor a local one has. */
async function onlyOnRemote(repoId: RepoId, branch: Branch, all: readonly Branch[]): Promise<number> {
  const others = [
    mainBranch(all),
    ...all.filter((other) => other.remote === null && other.upstream === branch.name),
  ].filter((other) => other !== undefined && other.fullName !== branch.fullName) as Branch[];
  const counts = await Promise.all(
    others.map((other) => compareBranches(repoId, other.fullName, branch.fullName)),
  );
  return counts.length === 0 ? 1 : Math.min(...counts.map((comparison) => comparison.rightTotal));
}

/** Deletes branches of a server. Undo cannot bring them back, so it always says what is lost. */
export async function deleteOnRemote(repoId: RepoId, branches: readonly Branch[]): Promise<boolean> {
  const all = await readBranches(repoId);
  const remotes = [...new Set(branches.flatMap((branch) => branch.remote ?? []))];
  let done = true;
  for (const remote of remotes) {
    const own = branches.filter((branch) => branch.remote === remote);
    const [first] = own;
    if (!first) continue;
    // The server refuses if someone pushed since the last fetch: what is deleted is what is shown.
    const refs = own.map(
      ({ shortName, sha }): PushRef => ({
        source: null,
        destination: `refs/heads/${shortName}`,
        force: { type: "withLease", expected: sha },
      }),
    );
    const lost = await Promise.all(own.map((branch) => onlyOnRemote(repoId, branch, all)));
    const isDefault = own.some((branch) => branch.isDefault);
    const count = lost.reduce((sum, commits) => sum + commits, 0);
    const confirmed = await confirmDestructive({
      title: text("deleteRemote.title", { count: own.length, name: first.shortName, remote }),
      description: text(count > 0 ? "deleteRemote.helpLosing" : "deleteRemote.help", { count, remote }),
      losses: own.map((branch, i) => ({
        key: branch.fullName,
        label: branch.name,
        detail: lost[i] ? text("deleteRemote.only", { count: lost[i] }) : text("deleteRemote.safe"),
      })),
      lossesTitle: text("deleteRemote.list", { remote }),
      confirmLabel: text("deleteRemote.confirm", { remote }),
      command: pushCommand(remote, refs),
      acknowledge: isDefault ? text("deleteRemote.default", { remote }) : undefined,
    });
    if (!confirmed) return false;
    const result = await runOperation({
      repoId,
      title: text("deleteRemote.running", { remote }),
      command: pushCommand(remote, refs),
      run: async (opId) => accepted(await pushRefs(repoId, opId, remote, refs, {}, true)),
      success: text("deleteRemote.done", { count: own.length, name: first.shortName, remote }),
    });
    done &&= result !== undefined;
  }
  return done;
}

/** The local branch and the one it follows. The remote one goes first: only that one asks. */
export async function deleteEverywhere(repoId: RepoId, branch: Branch): Promise<void> {
  const upstream = (await readBranches(repoId)).find((other) => other.name === branch.upstream);
  if (upstream && !(await deleteOnRemote(repoId, [upstream]))) return;
  await deleteBranches(repoId, [branch]);
}

/** Of a mixed selection, local and remote branches are two different questions. */
export async function deleteSelection(repoId: RepoId, branches: readonly Branch[]): Promise<void> {
  const local = branches.filter((branch) => branch.remote === null);
  const remote = branches.filter((branch) => branch.remote !== null);
  if (local.length > 0) await deleteBranches(repoId, local);
  if (remote.length > 0) await deleteOnRemote(repoId, remote);
}

/* ------------------------------------------------------------------ change */

/** Moves a branch that is not checked out up to its upstream. No commit is left behind. */
export async function fastForward(repoId: RepoId, branches: readonly Branch[]): Promise<void> {
  const movable = branches.filter(canFastForward);
  if (movable.length === 0) return;
  const all = await readBranches(repoId);
  let moved = 0;
  await runOperation({
    repoId,
    title: text("forward.running", { count: movable.length, name: movable[0]?.name }),
    command: formatCommand("branch", "--force", movable[0]?.name, movable[0]?.upstream),
    run: async () => {
      for (const branch of movable) {
        const upstream = all.find((other) => other.name === branch.upstream);
        if (!upstream) continue;
        // Asked again now: the list on screen may be old, and moving would then lose commits.
        const { leftTotal } = await compareBranches(repoId, branch.fullName, upstream.fullName);
        if (leftTotal > 0) continue;
        await createBranch(repoId, branch.name, { start: upstream.fullName, force: true });
        moved++;
      }
    },
  });
  if (moved === 0) return;
  toast({
    tone: "success",
    title: text("forward.done", { count: moved, name: movable[0]?.name, upstream: movable[0]?.upstream }),
    onUndo: () => void undoOperations(repoId, moved),
  });
}

/** Moves an existing branch to another commit. Commits it leaves can be found again with Undo. */
export async function moveBranch(repoId: RepoId, name: string, start: string): Promise<boolean> {
  let done = false;
  await runOperation({
    repoId,
    title: text("move.running", { name }),
    command: formatCommand("branch", "--force", name, shortRef(start)),
    run: async () => {
      await createBranch(repoId, name, { start, force: true });
      done = true;
    },
  });
  if (done) {
    toast({
      tone: "success",
      title: text("move.done", { name, start: shortRef(start) }),
      onUndo: () => void undoOperation(repoId),
    });
  }
  return done;
}

/** Changes which branch it follows, and offers to go back. */
export async function follow(repoId: RepoId, branch: Branch, upstream: string | null): Promise<boolean> {
  const before = branch.upstream && !branch.upstreamGone ? `refs/remotes/${branch.upstream}` : null;
  const change = async (to: string | null) => {
    let done = false;
    await runOperation({
      repoId,
      title: text("upstream.running", { name: branch.name }),
      command: formatCommand(
        "branch",
        to ? `--set-upstream-to=${shortRef(to)}` : "--unset-upstream",
        branch.name,
      ),
      run: async () => {
        await setUpstream(repoId, branch.name, to);
        done = true;
      },
      refresh: ["refs", "config"],
    });
    return done;
  };
  const done = await change(upstream);
  if (done) {
    toast({
      tone: "success",
      title: upstream
        ? text("upstream.set", { name: branch.name, upstream: shortRef(upstream) })
        : text("upstream.unset", { name: branch.name }),
      onUndo: branch.upstreamGone ? undefined : () => void change(before),
    });
  }
  return done;
}

/**
 * Renames a branch here, and on the server if asked: git has no command for that, so the new name is sent,
 * then the old one is deleted. The caller has checked that the server has nothing more than this branch.
 * Deleting the old name asks first, and nothing is renamed if the answer is no.
 */
export async function rename(
  repoId: RepoId,
  branch: Branch,
  to: string,
  upstream: Branch | null,
): Promise<boolean> {
  if (upstream?.remote && !(await confirmOldName(to, upstream))) return false;
  const local = await runOperation({
    repoId,
    title: text("rename.running", { name: branch.name }),
    command: formatCommand("branch", "--move", branch.name, to),
    run: () => renameBranch(repoId, branch.name, to).then(() => true),
    refresh: ["refs", "config"],
  });
  if (!local) return false;
  const back = () =>
    void runOperation({
      repoId,
      title: text("rename.running", { name: to }),
      run: () => renameBranch(repoId, to, branch.name),
      refresh: ["refs", "config"],
    });
  if (!upstream?.remote) {
    toast({ tone: "success", title: text("rename.done", { from: branch.name, to }), onUndo: back });
    return true;
  }
  const { remote } = upstream;
  const refs = renameRefs(to, upstream);
  const sent = await runOperation({
    repoId,
    title: text("rename.runningRemote", { remote }),
    command: pushCommand(remote, refs, { setUpstream: true, atomic: true }),
    run: async (opId) =>
      accepted(await pushRefs(repoId, opId, remote, refs, { setUpstream: true, atomic: true }, true)),
  });
  toast(
    sent
      ? { tone: "success", title: text("rename.doneRemote", { from: branch.name, to, remote }) }
      : { title: text("rename.onlyLocal", { to, remote }), onUndo: back },
  );
  return true;
}

function confirmOldName(to: string, upstream: Branch): Promise<boolean> {
  const remote = upstream.remote ?? "";
  return confirmDestructive({
    title: text("deleteRemote.title", { count: 1, name: upstream.shortName, remote }),
    description: text("rename.warningHelp"),
    losses: [{ key: upstream.fullName, label: upstream.name }],
    lossesTitle: text("deleteRemote.list", { remote }),
    confirmLabel: text("deleteRemote.confirm", { remote }),
    command: pushCommand(remote, renameRefs(to, upstream), { setUpstream: true, atomic: true }),
    acknowledge: upstream.isDefault ? text("deleteRemote.default", { remote }) : undefined,
  });
}

export const renameRefs = (to: string, upstream: Branch): PushRef[] => [
  { source: `refs/heads/${to}`, destination: `refs/heads/${to}` },
  {
    source: null,
    destination: `refs/heads/${upstream.shortName}`,
    force: { type: "withLease", expected: upstream.sha },
  },
];
