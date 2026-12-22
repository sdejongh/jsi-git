import i18n from "i18next";
import type { LfsMigrateOptions } from "@/bindings/LfsMigrateOptions";
import type { LfsMigration } from "@/bindings/LfsMigration";
import type { LfsTransferOptions } from "@/bindings/LfsTransferOptions";
import { confirmDestructive, formatCommand, openDialog, toast } from "@/components";
import { guard, navigate, runOperation } from "@/extensions";
import {
  fetchLfs,
  getLfsInfo,
  installLfs,
  lockLfsFile,
  migrateLfs,
  pruneLfs,
  pullLfs,
  pushLfs,
  trackWithLfs,
  uninstallLfs,
  unlockLfsFile,
  untrackFromLfs,
} from "@/ipc/lfs";
import type { RepoId, Scope } from "@/ipc/types";
import { everything } from "@/sequencer/run";
import { patternFor, showPattern } from "./model";
import { PruneDialog } from "./PruneDialog";
import { TrackDialog } from "./TrackDialog";
import { TransferDialog } from "./TransferDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`lfs:${key}`, values);
const refresh: Scope[] = ["status", "config"];
const done = async (work: Promise<unknown>) => {
  await work;
  return true;
};

export const openPrune = (repoId: RepoId) => openDialog(<PruneDialog repoId={repoId} />);
export const openTransfer = (repoId: RepoId, direction: "fetch" | "push", remote: string | null) =>
  openDialog(<TransferDialog repoId={repoId} direction={direction} remote={remote} />);

/** From the menu of a file: proposes the pattern of all those of its kind. */
export const openTrack = (repoId: RepoId, path?: string): Promise<void> =>
  guard(repoId, async () => {
    if (!(await getLfsInfo(repoId)).installed) return navigate("lfs", {}, repoId);
    await openDialog(<TrackDialog repoId={repoId} initial={path === undefined ? "" : patternFor(path)} />);
  });

export const install = (repoId: RepoId, local: boolean) =>
  runOperation({
    repoId,
    title: text("install.running"),
    command: formatCommand("lfs", "install", local && "--local"),
    run: () => done(installLfs(repoId, local)),
    success: text("install.done"),
    refresh,
  });

/** Nothing is lost: large files downloaded stay as they are, and setting it up again is one click. */
export const uninstall = (repoId: RepoId, local: boolean) =>
  runOperation({
    repoId,
    title: text("uninstall.running"),
    command: formatCommand("lfs", "uninstall", local && "--local"),
    run: () => done(uninstallLfs(repoId, local)),
    success: text("uninstall.done"),
    refresh,
  });

export async function track(repoId: RepoId, patterns: string[], lockable: boolean): Promise<boolean> {
  const tracked = await runOperation({
    repoId,
    title: text("track.running"),
    command: formatCommand("lfs", "track", lockable && "--lockable", "--", ...patterns),
    run: () => done(trackWithLfs(repoId, patterns, lockable)),
    refresh,
  });
  if (!tracked) return false;
  toast({
    tone: "success",
    title: text("track.done", { count: patterns.length, pattern: patterns[0] }),
    description: text("track.doneHelp"),
    action: { label: text("toCommit"), onSelect: () => navigate("changes", {}, repoId) },
  });
  return true;
}

export async function untrack(repoId: RepoId, pattern: string, lockable: boolean): Promise<void> {
  const untracked = await runOperation({
    repoId,
    title: text("untrack.running"),
    command: formatCommand("lfs", "untrack", "--", pattern),
    run: () => done(untrackFromLfs(repoId, [pattern])),
    refresh,
  });
  if (!untracked) return;
  toast({
    tone: "success",
    title: text("untrack.done", { pattern: showPattern(pattern) }),
    description: text("track.doneHelp"),
    onUndo: () => void track(repoId, [showPattern(pattern)], lockable),
  });
}

export const pull = (repoId: RepoId, remote: string | null) =>
  runOperation({
    repoId,
    title: text("pull.running"),
    command: formatCommand("lfs", "pull", remote),
    run: (opId) => done(pullLfs(repoId, opId, remote)),
    success: text("pull.done"),
    refresh,
  });

export function transferCommand(direction: "fetch" | "push", options: LfsTransferOptions): string {
  const { all, remote, branch } = options;
  return formatCommand(
    "lfs",
    direction,
    all && "--all",
    remote ?? (direction === "push" || branch ? "origin" : null),
    branch,
  );
}

export const transfer = (repoId: RepoId, direction: "fetch" | "push", options: LfsTransferOptions) =>
  runOperation({
    repoId,
    title: text(`${direction}.running`),
    command: transferCommand(direction, options),
    run: (opId) => done((direction === "fetch" ? fetchLfs : pushLfs)(repoId, opId, options)),
    success: text(`${direction}.done`),
    refresh,
  });

export const lock = (repoId: RepoId, path: string, remote: string | null) =>
  runOperation({
    repoId,
    title: text("locks.locking"),
    command: formatCommand("lfs", "lock", remote && `--remote=${remote}`, "--", path),
    run: (opId) => done(lockLfsFile(repoId, opId, path, remote)),
    success: text("locks.locked", { path }),
    refresh: ["refs"],
  });

/** Someone else's lock says that they are working on the file: `force` asks first. */
export async function unlock(
  repoId: RepoId,
  { path, owner }: { path: string; owner: string | null },
  remote: string | null,
  force: boolean,
): Promise<void> {
  const command = formatCommand(
    "lfs",
    "unlock",
    remote && `--remote=${remote}`,
    force && "--force",
    "--",
    path,
  );
  if (
    force &&
    !(await confirmDestructive({
      title: text("locks.forceTitle", { path }),
      description: owner ? text("locks.forceHelpOwner", { owner }) : text("locks.forceHelp"),
      losses: [],
      confirmLabel: text("locks.force"),
      command,
    }))
  ) {
    return;
  }
  await runOperation({
    repoId,
    title: text("locks.unlocking"),
    command,
    run: (opId) => done(unlockLfsFile(repoId, opId, path, remote, force)),
    success: text("locks.unlocked", { path }),
    refresh: ["refs"],
  });
}

export const prune = (repoId: RepoId, verifyRemote: boolean) =>
  runOperation({
    repoId,
    title: text("prune.running"),
    command: formatCommand("lfs", "prune", verifyRemote && "--verify-remote"),
    run: (opId) => pruneLfs(repoId, opId, false, verifyRemote),
    success: text("prune.done"),
    refresh,
  });

export function migrateCommand(migration: LfsMigration, options: LfsMigrateOptions): string {
  return formatCommand(
    "lfs",
    "migrate",
    migration,
    options.everything && "--everything",
    options.include?.length ? `--include=${options.include.join(",")}` : null,
    options.exclude?.length ? `--exclude=${options.exclude.join(",")}` : null,
    ...(options.branches ?? []),
  );
}

/** Replaces commits. `published`: some may already be on a server, so other people are concerned. */
export async function migrate(
  repoId: RepoId,
  migration: "import" | "export",
  options: LfsMigrateOptions,
  published: boolean,
): Promise<boolean> {
  const command = migrateCommand(migration, options);
  if (published) {
    const confirmed = await confirmDestructive({
      title: text("migrate.publishedTitle"),
      description: text("migrate.publishedHelp"),
      losses: [],
      confirmLabel: text("migrate.confirm"),
      command,
      acknowledge: text("migrate.acknowledge"),
    });
    if (!confirmed) return false;
  }
  const report = await runOperation({
    repoId,
    title: text("migrate.running"),
    command,
    run: (opId) => migrateLfs(repoId, opId, migration, options),
    success: text("migrate.done"),
    undoable: true,
    refresh: [...everything, "config"],
  });
  return report !== undefined;
}
