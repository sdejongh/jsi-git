import type { FsckOptions } from "@/bindings/FsckOptions";
import type { FsckReport } from "@/bindings/FsckReport";
import type { GcOptions } from "@/bindings/GcOptions";
import type { LargeObject } from "@/bindings/LargeObject";
import type { MaintenanceScheduler } from "@/bindings/MaintenanceScheduler";
import type { MaintenanceTask } from "@/bindings/MaintenanceTask";
import type { MultiPackIndexAction } from "@/bindings/MultiPackIndexAction";
import type { ObjectCounts } from "@/bindings/ObjectCounts";
import type { RepackOptions } from "@/bindings/RepackOptions";
import type { StatusAcceleration } from "@/bindings/StatusAcceleration";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/** Needs `confirmed`, unless `prune` is "never" with `keepReflogs`: then nothing recoverable is lost. */
export const runGc = (repoId: RepoId, options: GcOptions, confirmed: boolean, opId: string) =>
  call<void>("maint_gc", { repoId, options, confirmed, opId });
export const repack = (repoId: RepoId, options: RepackOptions, confirmed: boolean, opId: string) =>
  call<void>("maint_repack", { repoId, options, confirmed, opId });
/** Returns the objects that are deleted, or would be with `dryRun`. */
export const prune = (
  repoId: RepoId,
  expire: string | null,
  dryRun: boolean,
  confirmed: boolean,
  opId: string,
) => call<string[]>("maint_prune", { repoId, expire, dryRun, confirmed, opId });
export const packRefs = (repoId: RepoId) => call<void>("maint_pack_refs", { repoId });
export const writeCommitGraph = (repoId: RepoId, changedPaths: boolean, opId: string) =>
  call<void>("maint_write_commit_graph", { repoId, changedPaths, opId });
export const verifyCommitGraph = (repoId: RepoId, opId: string) =>
  call<void>("maint_verify_commit_graph", { repoId, opId });
export const multiPackIndex = (repoId: RepoId, action: MultiPackIndexAction, opId: string) =>
  call<void>("maint_multi_pack_index", { repoId, action, opId });
export const checkIntegrity = (repoId: RepoId, options: FsckOptions, opId: string) =>
  call<FsckReport>("maint_fsck", { repoId, options, opId });
export const countObjects = (repoId: RepoId) => call<ObjectCounts>("maint_count_objects", { repoId });
/** Reads the whole history: long on a large repository. */
export const findLargeObjects = (repoId: RepoId, count: number, opId: string) =>
  call<LargeObject[]>("maint_large_objects", { repoId, count, opId });
/** Needs `confirmed` with the task `gc`, or without any task. */
export const runMaintenance = (
  repoId: RepoId,
  tasks: MaintenanceTask[],
  auto: boolean,
  confirmed: boolean,
  opId: string,
) => call<void>("maint_run", { repoId, tasks, auto, confirmed, opId });

/** Installs a scheduled task on the computer: ask first. */
export const startSchedule = (repoId: RepoId, scheduler: MaintenanceScheduler) =>
  call<void>("maint_start_schedule", { repoId, scheduler });
/** Removes it, for all repositories. */
export const stopSchedule = (repoId: RepoId) => call<void>("maint_stop_schedule", { repoId });
export const registerRepository = (repoId: RepoId) => call<void>("maint_register", { repoId });
export const unregisterRepository = (repoId: RepoId) => call<void>("maint_unregister", { repoId });
export const getRegistered = (repoId: RepoId) => call<string[]>("maint_registered", { repoId });

export const getStatusAcceleration = (repoId: RepoId) =>
  call<StatusAcceleration>("maint_status_acceleration", { repoId });
export const setFsmonitor = (repoId: RepoId, enabled: boolean) =>
  call<void>("maint_set_fsmonitor", { repoId, enabled });
export const setUntrackedCache = (repoId: RepoId, enabled: boolean) =>
  call<void>("maint_set_untracked_cache", { repoId, enabled });

export const getScalarRepositories = (repoId: RepoId) => call<string[]>("maint_scalar_list", { repoId });
/** With `maintenance`, also installs the scheduled task: ask first. */
export const registerScalar = (repoId: RepoId, maintenance: boolean, opId: string) =>
  call<void>("maint_scalar_register", { repoId, maintenance, opId });
export const unregisterScalar = (repoId: RepoId) => call<void>("maint_scalar_unregister", { repoId });
export const reconfigureScalar = (repoId: RepoId) => call<void>("maint_scalar_reconfigure", { repoId });

/** Writes a zip and returns its path. With `includeRepository` it can hold secrets. */
export const writeDiagnosis = (repoId: RepoId, directory: string, includeRepository: boolean, opId: string) =>
  call<string>("maint_diagnose", { repoId, directory, includeRepository, opId });
export const writeBugReport = (repoId: RepoId, directory: string) =>
  call<string>("maint_bugreport", { repoId, directory });

export const useObjectCounts = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["objectCounts"], () => countObjects(repoId));
export const useRegistered = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["maintained"], () => getRegistered(repoId));
export const useScalarRepositories = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["scalar"], () => getScalarRepositories(repoId));
export const useStatusAcceleration = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["acceleration"], () => getStatusAcceleration(repoId));
