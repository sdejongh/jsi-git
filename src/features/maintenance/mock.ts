import type { FsckOptions } from "@/bindings/FsckOptions";
import type { FsckReport } from "@/bindings/FsckReport";
import type { GcOptions } from "@/bindings/GcOptions";
import type { LargeObject } from "@/bindings/LargeObject";
import type { ObjectCounts } from "@/bindings/ObjectCounts";
import type { RepackOptions } from "@/bindings/RepackOptions";
import type { StatusAcceleration } from "@/bindings/StatusAcceleration";
import { changed, logCommand, type MockHandlers, mockError, mockRepo, playProgress } from "@/ipc/mock";
import type { RepoId } from "@/ipc/types";
import { lostCommits, openRepo } from "@/sequencer/mock";

type Target = { repoId: RepoId };
type Running = Target & { opId: string };
type Confirmed = { confirmed?: boolean };

interface State {
  counts: ObjectCounts;
  acceleration: StatusAcceleration;
}
const states = new WeakMap<ReturnType<typeof mockRepo>, State>();
/** Those the user has chosen, for all repositories. */
const registered = new Set<string>();
const scalar = new Set<string>();

function stateOf(repoId: RepoId): State {
  const repo = mockRepo(repoId);
  const known = states.get(repo) ?? {
    counts: {
      loose: 1843,
      looseSizeKib: 9120,
      inPack: 24_310,
      packs: 12,
      packSizeKib: 52_480,
      prunePackable: 0,
      garbage: 0,
      garbageSizeKib: 0,
    },
    acceleration: {
      fsmonitorSupported: true,
      fsmonitorRunning: false,
      fsmonitor: null,
      untrackedCache: null,
    },
  };
  states.set(repo, known);
  return known;
}
const pathOf = (repoId: RepoId) => mockRepo(repoId).repo.path;

function pack(repoId: RepoId): void {
  const { counts } = stateOf(repoId);
  if (counts.loose === 0 && counts.packs === 1) return;
  counts.inPack += counts.loose;
  counts.packSizeKib = Math.round((counts.packSizeKib + counts.looseSizeKib) * 0.7);
  Object.assign(counts, { loose: 0, looseSizeKib: 0, packs: 1 });
}
/** Nothing leads to the lost commits: once deleted, they are not found any more. */
function forgetLost(repoId: RepoId): void {
  const repo = openRepo(repoId);
  const lost = new Set(lostCommits(repoId).map(({ oid }) => oid));
  const kept = repo.commits.filter(({ oid }) => !lost.has(oid));
  repo.commits.splice(0, repo.commits.length, ...kept);
}
const confirm = (confirmed: boolean | undefined, what: string) => {
  if (!confirmed) throw mockError("confirmationRequired", `${what} cannot be undone`);
};

async function work({ repoId, opId }: Running, args: string[], run: () => void = () => {}): Promise<void> {
  await playProgress(opId, repoId, ["Compressing objects"], 900);
  run();
  logCommand(repoId, args, { durationMs: 2400 });
  changed(repoId, "refs", "config");
}

export const mockHandlers: MockHandlers = {
  maint_gc: ({ options, confirmed, ...target }: Running & Confirmed & { options: GcOptions }) => {
    if (!(options.keepReflogs && options.prune === "never"))
      confirm(confirmed, "deleting unreachable objects");
    return work(target, ["gc", `--prune=${options.prune ?? "2.weeks.ago"}`], () => {
      pack(target.repoId);
      if (options.prune === "now") forgetLost(target.repoId);
    });
  },
  maint_repack: ({ confirmed, ...target }: Running & Confirmed & { options: RepackOptions }) => {
    confirm(confirmed, "repacking");
    return work(target, ["repack", "-A", "-d"], () => pack(target.repoId));
  },
  maint_prune: ({ dryRun, confirmed, repoId }: Running & Confirmed & { dryRun: boolean }) => {
    if (!dryRun) confirm(confirmed, "pruning objects");
    const found = lostCommits(repoId).map(({ oid }) => oid);
    if (!dryRun) forgetLost(repoId);
    logCommand(repoId, ["prune", "--verbose", ...(dryRun ? ["--dry-run"] : [])]);
    return found;
  },
  maint_pack_refs: ({ repoId }: Target) => {
    logCommand(repoId, ["pack-refs", "--all", "--prune"]);
  },
  maint_write_commit_graph: (target: Running) => work(target, ["commit-graph", "write", "--reachable"]),
  maint_verify_commit_graph: (target: Running) => work(target, ["commit-graph", "verify"]),
  maint_multi_pack_index: ({ action, ...target }: Running & { action: string }) =>
    work(target, ["multi-pack-index", action]),
  maint_fsck: async ({ options, ...target }: Running & { options: FsckOptions }): Promise<FsckReport> => {
    await work(target, ["fsck"]);
    const issue = options.unreachable ? ("unreachable" as const) : ("dangling" as const);
    return {
      isHealthy: true,
      findings: lostCommits(target.repoId).map(({ oid }) => ({
        issue,
        objectKind: "commit",
        oid,
        message: `${issue} commit ${oid}`,
      })),
    };
  },
  maint_count_objects: ({ repoId }: Target): ObjectCounts => ({ ...stateOf(repoId).counts }),
  maint_large_objects: async ({ count, ...target }: Running & { count: number }): Promise<LargeObject[]> => {
    await work(target, ["cat-file", "--batch-all-objects", "--batch-check"]);
    const files: [string[], number, number][] = [
      [["docs/demo.mp4"], 38_400_000, 37_900_000],
      [["assets/hero@2x.png", "assets/hero.png"], 6_120_000, 6_080_000],
      [["fixtures/orders-2024.json"], 9_800_000, 1_240_000],
      [["package-lock.json"], 812_000, 176_000],
      [["src/generated/schema.ts"], 402_000, 61_000],
    ];
    return files.slice(0, count).map(([paths, size, diskSize], i) => ({
      oid: `${i + 1}`.repeat(40),
      size,
      diskSize,
      paths,
    }));
  },
  maint_run: ({ tasks, confirmed, ...target }: Running & Confirmed & { tasks: string[] }) => {
    if (tasks.length === 0 || tasks.includes("gc")) confirm(confirmed, "deleting unreachable objects");
    return work(target, ["maintenance", "run"]);
  },
  maint_start_schedule: ({ repoId }: Target) => {
    registered.add(pathOf(repoId));
    logCommand(repoId, ["maintenance", "start"]);
    changed(repoId, "config");
  },
  maint_stop_schedule: ({ repoId }: Target) => {
    logCommand(repoId, ["maintenance", "stop"]);
  },
  maint_register: ({ repoId }: Target) => {
    registered.add(pathOf(repoId));
    changed(repoId, "config");
  },
  maint_unregister: ({ repoId }: Target) => {
    registered.delete(pathOf(repoId));
    changed(repoId, "config");
  },
  maint_registered: () => [...registered],
  maint_status_acceleration: ({ repoId }: Target): StatusAcceleration => ({
    ...stateOf(repoId).acceleration,
  }),
  maint_set_fsmonitor: ({ repoId, enabled }: Target & { enabled: boolean }) => {
    Object.assign(stateOf(repoId).acceleration, { fsmonitor: `${enabled}`, fsmonitorRunning: enabled });
    changed(repoId, "config");
  },
  maint_set_untracked_cache: ({ repoId, enabled }: Target & { enabled: boolean }) => {
    stateOf(repoId).acceleration.untrackedCache = `${enabled}`;
    changed(repoId, "config");
  },
  maint_scalar_list: () => [...scalar],
  maint_scalar_register: ({ repoId }: Running) => {
    scalar.add(pathOf(repoId));
    changed(repoId, "config");
  },
  maint_scalar_unregister: ({ repoId }: Target) => {
    scalar.delete(pathOf(repoId));
    changed(repoId, "config");
  },
  maint_scalar_reconfigure: ({ repoId }: Target) => changed(repoId, "config"),
  maint_diagnose: async ({ directory, ...target }: Running & { directory: string }) => {
    await work(target, ["diagnose"]);
    return `${directory}/git-diagnostics-20260612.zip`;
  },
  maint_bugreport: ({ directory }: Target & { directory: string }) =>
    `${directory}/git-bugreport-20260612.txt`,
};
