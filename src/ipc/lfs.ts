import type { LfsChange } from "@/bindings/LfsChange";
import type { LfsFile } from "@/bindings/LfsFile";
import type { LfsInfo } from "@/bindings/LfsInfo";
import type { LfsLock } from "@/bindings/LfsLock";
import type { LfsMigrateOptions } from "@/bindings/LfsMigrateOptions";
import type { LfsMigration } from "@/bindings/LfsMigration";
import type { LfsPattern } from "@/bindings/LfsPattern";
import type { LfsTransferOptions } from "@/bindings/LfsTransferOptions";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

export const getLfsInfo = (repoId: RepoId) => call<LfsInfo>("lfs_info", { repoId });
/** `local` limits it to this repository; otherwise it is for all those of the user. */
export const installLfs = (repoId: RepoId, local: boolean) => call<void>("lfs_install", { repoId, local });
export const uninstallLfs = (repoId: RepoId, local: boolean) =>
  call<void>("lfs_uninstall", { repoId, local });
export const listLfsPatterns = (repoId: RepoId) => call<LfsPattern[]>("lfs_patterns", { repoId });
/** Writes `.gitattributes`. The files already committed do not change. */
export const trackWithLfs = (repoId: RepoId, patterns: string[], lockable: boolean) =>
  call<void>("lfs_track", { repoId, patterns, lockable });
export const untrackFromLfs = (repoId: RepoId, patterns: string[]) =>
  call<void>("lfs_untrack", { repoId, patterns });
export const listLfsFiles = (repoId: RepoId) => call<LfsFile[]>("lfs_files", { repoId });
export const listLfsChanges = (repoId: RepoId) => call<LfsChange[]>("lfs_status", { repoId });
export const fetchLfs = (repoId: RepoId, opId: string, options: LfsTransferOptions) =>
  call<void>("lfs_fetch", { repoId, options, opId });
export const pullLfs = (repoId: RepoId, opId: string, remote: string | null) =>
  call<void>("lfs_pull", { repoId, remote, opId });
export const pushLfs = (repoId: RepoId, opId: string, options: LfsTransferOptions) =>
  call<void>("lfs_push", { repoId, options, opId });
export const listLfsLocks = (repoId: RepoId, remote: string | null) =>
  call<LfsLock[]>("lfs_locks", { repoId, remote });
export const lockLfsFile = (repoId: RepoId, opId: string, path: string, remote: string | null) =>
  call<void>("lfs_lock", { repoId, path, remote, opId });
/** `force` releases the lock of someone else. */
export const unlockLfsFile = (
  repoId: RepoId,
  opId: string,
  path: string,
  remote: string | null,
  force: boolean,
) => call<void>("lfs_unlock", { repoId, path, remote, force, confirmed: force, opId });
/** Returns the report of git-lfs. */
export const pruneLfs = (repoId: RepoId, opId: string, dryRun: boolean, verifyRemote: boolean) =>
  call<string>("lfs_prune", { repoId, dryRun, verifyRemote, confirmed: !dryRun, opId });
/** Returns the report of git-lfs. Without `info`, commits are replaced. */
export const migrateLfs = (
  repoId: RepoId,
  opId: string,
  migration: LfsMigration,
  options: LfsMigrateOptions,
) => call<string>("lfs_migrate", { repoId, migration, options, opId });

export const useLfsInfo = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["lfsInfo"], () => getLfsInfo(repoId));
/** Nothing to ask without the program: every other command fails. */
export const useLfsFiles = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["lfsFiles"], () => listLfsFiles(repoId));
export const useLfsChanges = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["lfsChanges"], () => listLfsChanges(repoId));
export const useLfsPatterns = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["lfsPatterns"], () => listLfsPatterns(repoId));
/** Asks the server, so only once the user wants it. */
export const useLfsLocks = (repoId: RepoId, remote: string | null, enabled: boolean) =>
  useRepoQuery(repoId, "refs", ["lfsLocks", remote], () => listLfsLocks(repoId, remote), { enabled });
