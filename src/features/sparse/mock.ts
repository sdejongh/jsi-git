import type { BackfillOptions } from "@/bindings/BackfillOptions";
import type { CloneExtent } from "@/bindings/CloneExtent";
import type { Deepen } from "@/bindings/Deepen";
import type { SparseFolder } from "@/bindings/SparseFolder";
import type { SparseOptions } from "@/bindings/SparseOptions";
import type { SparsePreview } from "@/bindings/SparsePreview";
import type { SparseState } from "@/bindings/SparseState";
import {
  asOperation,
  changed,
  logCommand,
  type MockHandlers,
  mockError,
  mockRepo,
  playProgress,
} from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import type { RepoId } from "@/ipc/types";

type Repo = { repoId: RepoId };
type Choice = Repo & { entries: string[]; options: SparseOptions | null; confirmed?: boolean | null };

const files = [
  "README.md",
  "package.json",
  ...["config.rs", "main.rs", "routes/auth.rs", "routes/session.rs", "store/index.rs"].map((n) => `src/${n}`),
  ...["guide/start.md", "guide/deploy.md", "reference/api.md", "index.md"].map((n) => `docs/${n}`),
  ...["ios/App.swift", "android/App.kt", "shared/strings.json"].map((n) => `mobile/${n}`),
  ...["seed.sql", "large/cities.csv"].map((n) => `fixtures/${n}`),
];
/** What builds leave behind, which git ignores. */
const ignored = ["mobile/ios/build/", "docs/.cache/"];

interface Store {
  state: SparseState;
  extent: CloneExtent;
}
const stores = new WeakMap<MockRepo, Store>();

function storeOf(repo: MockRepo): Store {
  const known = stores.get(repo);
  if (known) return known;
  const store: Store = {
    state: { enabled: false, cone: true, sparseIndex: false, patterns: [] },
    extent: {
      isShallow: repo.info.isShallow,
      partial: repo.info.isShallow ? [{ name: "origin", filter: "blob:none" }] : [],
    },
  };
  stores.set(repo, store);
  return store;
}

const ancestors = (path: string) =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, i, parts) => parts.slice(0, i + 1).join("/"));

/** Folders follow the rules of git. Patterns are only guessed: the last one whose text the path contains. */
function isKept(path: string, entries: readonly string[], patterns: boolean): boolean {
  if (patterns) {
    let kept = false;
    for (const entry of entries) {
      const isOut = entry.startsWith("!");
      const text = entry.replace(/^!/, "").replaceAll("*", "").replace(/^\//, "");
      if (path.startsWith(text)) kept = !isOut;
    }
    return kept;
  }
  const own = ancestors(path);
  const folder = own.at(-1);
  if (folder === undefined || own.some((item) => entries.includes(item))) return true;
  return entries.some((entry) => entry.startsWith(`${folder}/`));
}

function keptNow(state: SparseState): string[] {
  return state.enabled ? files.filter((path) => isKept(path, state.patterns, !state.cone)) : files;
}

function preview({ repoId, entries, options }: Choice): SparsePreview {
  const repo = mockRepo(repoId);
  const patterns = options?.patterns === true;
  const now = new Set(keptNow(storeOf(repo).state));
  const next = new Set(files.filter((path) => isKept(path, entries, patterns)));
  const edited = new Set(repo.files.filter((file) => file.kind === "tracked").map((file) => file.path));
  const out = files.filter((path) => !next.has(path));
  const changedFiles = out.filter((path) => edited.has(path));
  return {
    total: files.length,
    kept: next.size,
    leaving: out.filter((path) => now.has(path) && !edited.has(path)).length,
    arriving: [...next].filter((path) => !now.has(path)).length,
    changed: changedFiles,
    ignored: patterns
      ? []
      : ignored.filter((path) => {
          const folder = path.split("/").slice(0, -2).join("/");
          return (
            !isKept(`${folder}/x`, entries, false) && [...now].some((file) => file.startsWith(`${folder}/`))
          );
        }),
  };
}

function requireNoLoss(args: Choice): void {
  if (!args.confirmed && preview(args).ignored.length > 0) {
    throw mockError("confirmationRequired", "deleting ignored files");
  }
}

const save = (repoId: RepoId, state: Partial<SparseState>) => {
  const store = storeOf(mockRepo(repoId));
  store.state = { ...store.state, ...state };
  changed(repoId, "status", "config");
};

export const mockHandlers: MockHandlers = {
  sparse_state: ({ repoId }: Repo) => storeOf(mockRepo(repoId)).state,
  sparse_folders: ({ repoId }: Repo): SparseFolder[] => {
    mockRepo(repoId);
    const counts = new Map<string, number>();
    for (const path of files) {
      for (const folder of ancestors(path)) counts.set(folder, (counts.get(folder) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, count]) => ({ path, files: count }));
  },
  sparse_preview: preview,
  sparse_clone_extent: ({ repoId }: Repo) => storeOf(mockRepo(repoId)).extent,
  sparse_set: asOperation("sparse_set", (args: Choice) => {
    const { repoId, entries, options } = args;
    requireNoLoss(args);
    const cone = options?.patterns !== true;
    logCommand(repoId, ["sparse-checkout", "set", "--stdin", cone ? "--cone" : "--no-cone"]);
    save(repoId, {
      enabled: true,
      cone,
      patterns: entries,
      ...(options?.sparseIndex !== undefined && { sparseIndex: options.sparseIndex }),
    });
  }),
  sparse_add: asOperation("sparse_add", ({ repoId, entries, confirmed }: Choice) => {
    const { state } = storeOf(mockRepo(repoId));
    if (!state.enabled) throw mockError("unknown", "fatal: no sparse-checkout to add to");
    const all = [...new Set([...state.patterns, ...entries])];
    requireNoLoss({ repoId, entries: all, options: null, confirmed });
    logCommand(repoId, ["sparse-checkout", "add", "--stdin"]);
    save(repoId, { patterns: all });
  }),
  sparse_reapply: asOperation(
    "sparse_reapply",
    ({ repoId, sparseIndex }: Repo & { sparseIndex: boolean | null }) => {
      logCommand(repoId, ["sparse-checkout", "reapply"]);
      save(repoId, sparseIndex === null ? {} : { sparseIndex });
    },
  ),
  sparse_disable: asOperation("sparse_disable", ({ repoId }: Repo) => {
    logCommand(repoId, ["sparse-checkout", "disable"]);
    save(repoId, { enabled: false, patterns: [] });
  }),
  sparse_backfill: asOperation(
    "sparse_backfill",
    async ({ repoId, opId, options }: Repo & { opId: string; options: BackfillOptions | null }) => {
      await playProgress(opId, repoId, ["Receiving objects"], 1500);
      logCommand(repoId, ["backfill", ...(options?.sparse ? ["--sparse"] : [])]);
      changed(repoId, "config");
    },
  ),
  sparse_deepen: asOperation(
    "sparse_deepen",
    async ({ repoId, opId, amount }: Repo & { opId: string; amount: Deepen }) => {
      await playProgress(opId, repoId, ["Receiving objects"], 1500);
      logCommand(repoId, ["fetch", `--${amount.type}`]);
      const { extent } = storeOf(mockRepo(repoId));
      if (amount.type === "unshallow") extent.isShallow = false;
      changed(repoId, "refs", "config");
    },
  ),
};
