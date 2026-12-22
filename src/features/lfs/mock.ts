import type { LfsFile } from "@/bindings/LfsFile";
import type { LfsLock } from "@/bindings/LfsLock";
import type { LfsMigrateOptions } from "@/bindings/LfsMigrateOptions";
import type { LfsMigration } from "@/bindings/LfsMigration";
import type { LfsPattern } from "@/bindings/LfsPattern";
import {
  asOperation,
  changed,
  logCommand,
  type MockHandlers,
  mockError,
  mockRepo,
  pause,
  playProgress,
} from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import { newOid } from "@/ipc/mock/refs";
import { restorePoint } from "@/ipc/mock/worktree";
import type { RepoId } from "@/ipc/types";

type Repo = { repoId: RepoId };
type Running = Repo & { opId: string };

interface Store {
  isInstalled: boolean;
  isConfigured: boolean;
  patterns: LfsPattern[];
  files: LfsFile[];
  locks: LfsLock[];
}
const stores = new WeakMap<MockRepo, Store>();

const pattern = (text: string, values: Partial<LfsPattern> = {}): LfsPattern => ({
  pattern: text.replaceAll(" ", "[[:space:]]"),
  source: ".gitattributes",
  isLockable: false,
  isExcluded: false,
  ...values,
});
const file = (path: string, size: number, isDownloaded = true): LfsFile => ({
  path,
  size,
  oid: newOid(),
  isDownloaded,
  isCheckedOut: isDownloaded,
});

/** The first repository does not use it, the second one does, the third has not the program. */
function storeOf(repo: MockRepo): Store {
  const known = stores.get(repo);
  if (known) return known;
  const isUsed = repo.repo.name === "harbor-web";
  const store: Store = {
    isInstalled: repo.repo.name !== "harbor-infra",
    isConfigured: true,
    patterns: isUsed
      ? [pattern("*.psd", { isLockable: true }), pattern("*.mp4"), pattern("docs/user guide.pdf")]
      : [],
    files: isUsed
      ? [
          file("art/banner.psd", 48_200_000),
          file("art/icons.psd", 7_340_000),
          file("docs/user guide.pdf", 12_800_000),
          file("media/tour.mp4", 214_000_000, false),
        ]
      : [],
    locks: isUsed
      ? [{ id: "17", path: "art/banner.psd", owner: "Ana Costa", lockedAt: "2026-05-04T09:12:00Z" }]
      : [],
  };
  stores.set(repo, store);
  return store;
}

/** Like the backend, everything but `lfs_info` needs the program. */
function open(repoId: RepoId): Store {
  const store = storeOf(mockRepo(repoId));
  if (!store.isInstalled) throw mockError("unsupported", "git-lfs is not installed");
  return store;
}

const transfer = (action: string) =>
  asOperation(`lfs_${action}`, async ({ repoId, opId }: Running) => {
    const store = open(repoId);
    await playProgress(
      opId,
      repoId,
      [action === "push" ? "Uploading LFS objects" : "Downloading LFS objects"],
      1200,
    );
    if (action === "fetch") store.files = store.files.map((item) => ({ ...item, isDownloaded: true }));
    if (action === "pull")
      store.files = store.files.map((item) => ({ ...item, isDownloaded: true, isCheckedOut: true }));
    logCommand(repoId, ["lfs", action], { durationMs: 1220 });
    changed(repoId, "status");
  });

const configure =
  (isConfigured: boolean) =>
  ({ repoId, local }: Repo & { local: boolean }) => {
    open(repoId).isConfigured = isConfigured;
    logCommand(repoId, ["lfs", isConfigured ? "install" : "uninstall", ...(local ? ["--local"] : [])]);
    changed(repoId, "config");
  };

export const mockHandlers: MockHandlers = {
  lfs_info: ({ repoId }: Repo) => {
    const { isInstalled, isConfigured } = storeOf(mockRepo(repoId));
    return {
      installed: isInstalled,
      version: isInstalled ? "git-lfs/3.7.1 (GitHub; linux amd64; go 1.25.1)" : null,
      isConfigured: isInstalled && isConfigured,
    };
  },
  lfs_install: configure(true),
  lfs_uninstall: configure(false),
  lfs_patterns: ({ repoId }: Repo) => open(repoId).patterns,
  lfs_track: ({ repoId, patterns, lockable }: Repo & { patterns: string[]; lockable: boolean }) => {
    const store = open(repoId);
    const added = patterns.map((text) => pattern(text, { isLockable: lockable }));
    const names = new Set(added.map((item) => item.pattern));
    store.patterns = [...store.patterns.filter((item) => !names.has(item.pattern)), ...added];
    logCommand(repoId, ["lfs", "track", ...(lockable ? ["--lockable"] : []), "--", ...patterns]);
    changed(repoId, "status", "config");
  },
  lfs_untrack: ({ repoId, patterns }: Repo & { patterns: string[] }) => {
    const store = open(repoId);
    store.patterns = store.patterns.filter((item) => !patterns.includes(item.pattern));
    logCommand(repoId, ["lfs", "untrack", "--", ...patterns]);
    changed(repoId, "status", "config");
  },
  lfs_files: ({ repoId }: Repo) => open(repoId).files,
  lfs_status: ({ repoId }: Repo) =>
    open(repoId)
      .files.slice(1, 2)
      .map(({ path }) => ({ path, status: "M" })),
  lfs_fetch: transfer("fetch"),
  lfs_pull: transfer("pull"),
  lfs_push: transfer("push"),
  lfs_locks: async ({ repoId }: Repo) => {
    const { locks } = open(repoId);
    await pause(300);
    return locks;
  },
  lfs_lock: asOperation("lfs_lock", async ({ repoId, path }: Running & { path: string }) => {
    const store = open(repoId);
    await pause(200);
    if (store.locks.some((item) => item.path === path)) {
      throw mockError("unknown", `Locking ${path} failed: Lock exists`);
    }
    const lock = { id: newOid(), path, owner: "Robin Doyle", lockedAt: new Date().toISOString() };
    store.locks = [...store.locks, lock];
    logCommand(repoId, ["lfs", "lock", "--", path]);
    changed(repoId, "refs");
  }),
  lfs_unlock: asOperation(
    "lfs_unlock",
    async ({
      repoId,
      path,
      force,
      confirmed,
    }: Running & { path: string; force: boolean; confirmed: boolean | null }) => {
      const store = open(repoId);
      if (force && !confirmed) {
        throw mockError("confirmationRequired", "releasing the lock of someone else");
      }
      await pause(200);
      const lock = store.locks.find((item) => item.path === path);
      if (lock?.owner !== "Robin Doyle" && !force) {
        throw mockError("unknown", `${path} is locked by ${lock?.owner}`);
      }
      store.locks = store.locks.filter((item) => item !== lock);
      logCommand(repoId, ["lfs", "unlock", ...(force ? ["--force"] : []), "--", path]);
      changed(repoId, "refs");
    },
  ),
  lfs_prune: asOperation(
    "lfs_prune",
    async ({ repoId, dryRun, confirmed }: Running & { dryRun: boolean; confirmed: boolean | null }) => {
      open(repoId);
      if (!dryRun && !confirmed) throw mockError("confirmationRequired", "pruning LFS files");
      await pause(300);
      logCommand(repoId, ["lfs", "prune", ...(dryRun ? ["--dry-run", "--verbose"] : [])]);
      return dryRun
        ? "prune: 9 local objects, 4 retained, done.\nprune: 5 files would be pruned (312 MB)\n * 4d7a214614ab (201 MB)\n * 9c1185a5c5e9 (111 MB)"
        : "prune: 9 local objects, 4 retained, done.\nprune: Deleting objects: 100% (5/5), done.";
    },
  ),
  lfs_migrate: asOperation(
    "lfs_migrate",
    async ({
      repoId,
      migration,
      options,
    }: Running & { migration: LfsMigration; options: LfsMigrateOptions | null }) => {
      const store = open(repoId);
      const repo = mockRepo(repoId);
      await pause(600);
      logCommand(repoId, ["lfs", "migrate", migration]);
      if (migration === "info") {
        return "*.zip          \t86 MB \t 4/4 files \t100%\n*.png          \t12 MB \t31/31 files\t100%\n*.ts           \t1.1 MB\t92/92 files\t100%";
      }
      if (repo.files.some((item) => item.kind === "tracked")) {
        throw mockError("dirtyWorktree", "override changes in your working copy?");
      }
      restorePoint(repoId, "lfsMigrate");
      const patterns = options?.include ?? [];
      store.patterns = store.patterns.filter((item) => !patterns.includes(item.pattern));
      if (migration === "import") store.patterns.push(...patterns.map((text) => pattern(text)));
      changed(repoId, "refs", "status", "config");
      return "";
    },
  ),
};
