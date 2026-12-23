import type { Commit } from "@/bindings/Commit";
import type { ConflictKind } from "@/bindings/ConflictKind";
import type { RefLabel } from "@/bindings/RefLabel";
import type { Settings } from "@/bindings/Settings";
import type {
  BranchList,
  ChangeKind,
  FileStatus,
  Operation,
  RegisteredRepo,
  Registry,
  Remote,
  RepoInfo,
  RepoSummary,
  StashEntry,
  Tag,
  UndoEntry,
} from "../types";
import { createHistory, createOid, createRandom, refLabel } from "./history";

/** Everything the mock backend knows about one repository. */
export interface MockRepo {
  repo: RegisteredRepo;
  summary: RepoSummary;
  info: RepoInfo;
  remotes: Remote[];
  /** What `status_get` lists. */
  files: FileStatus[];
  branches: BranchList;
  tags: Tag[];
  stashes: StashEntry[];
  /** Newest first. Made when first read: one repository has 100,000. */
  commits: Commit[];
  /** Newest first, like `redo`. */
  undo: UndoEntry[];
  redo: UndoEntry[];
  /** What was undone or redone. */
  reverted: UndoEntry[];
  /** What puts the repository back, by entry. An entry without one only says that it was undone. */
  restores: Map<string, Restore>;
}

/** Puts the repository back as it was, and returns what reverts that. */
export type Restore = () => Restore;

export interface MockState {
  registry: Registry;
  settings: Settings;
  repos: Map<string, MockRepo>;
}

export const noChange = {
  originalPath: null,
  kind: "tracked" as const,
  staged: null,
  unstaged: null,
  conflict: null,
  submodule: null,
};
const file = (path: string, staged: ChangeKind | null, unstaged: ChangeKind | null): FileStatus => ({
  ...noChange,
  path,
  staged,
  unstaged,
});
export const untracked = (path: string): FileStatus => ({ ...noChange, path, kind: "untracked" });
export const conflicted = (path: string, conflict: ConflictKind = "bothModified"): FileStatus => ({
  ...noChange,
  path,
  kind: "conflicted",
  conflict,
});

export interface RepoSeed {
  name: string;
  folder: string;
  group: string | null;
  branch?: string;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  files?: FileStatus[];
  /** Names branches where git has commits. */
  operation?: Pick<Operation, "kind"> & Partial<Operation>;
  commits?: number;
  /** Side branches open at once. */
  width?: number;
  missing?: boolean;
  untrusted?: boolean;
  /** What Undo offers to revert. */
  lastOperation?: string;
}

const seeds: RepoSeed[] = [
  {
    name: "harbor-api",
    folder: "/home/robin/work/harbor-api",
    group: "client",
    branch: "feat/rate-limits",
    ahead: 2,
    behind: 3,
    commits: 2400,
    lastOperation: "reset",
    files: [
      file("src/middleware/rate_limit.rs", "modified", null),
      file("src/middleware/mod.rs", "modified", null),
      file("tests/rate_limit.rs", "added", null),
      file("src/config.rs", null, "modified"),
      file("src/routes/session.rs", "modified", "modified"),
      untracked("docs/limits.md"),
      file("src/legacy/throttle.rs", null, "deleted"),
      untracked("fixtures/accès refusé.json"),
    ],
  },
  {
    name: "harbor-web",
    folder: "/home/robin/work/harbor-web",
    group: "client",
    branch: "main",
    ahead: 0,
    behind: 0,
    operation: {
      kind: "merge",
      commits: ["release/4.2"],
    },
    files: [
      conflicted("src/pages/Billing.tsx"),
      conflicted("package.json"),
      file("src/pages/Invoices.tsx", "modified", null),
      file("src/lib/money.ts", "added", null),
      { ...file("src/lib/currency.ts", "renamed", null), originalPath: "src/lib/devise.ts" },
      file("public/logo.png", null, "modified"),
      file("public/app.min.js", null, "modified"),
      file("scripts/deploy.sh", null, "modified"),
      {
        ...file("vendor/charts", null, "modified"),
        submodule: { commitChanged: true, hasModifiedFiles: true, hasUntrackedFiles: false },
      },
      file("legacy/print.css", null, "modified"),
      untracked("fixtures/events.sql"),
    ],
  },
  {
    name: "harbor-infra",
    folder: "/home/robin/work/harbor-infra",
    group: "client",
    branch: "main",
    behind: 5,
  },
  {
    name: "jsi-git",
    folder: "/home/robin/projects/jsi-git",
    group: "oss",
    branch: "feat/initial-app",
    ahead: 4,
    files: [file("docs/STATUS.md", null, "modified")],
  },
  { name: "tiny-diff", folder: "/home/robin/projects/tiny-diff", group: "oss", branch: "main" },
  {
    name: "lume",
    folder: "/home/robin/projects/lume",
    group: "oss",
    branch: "refactor/shaders",
    operation: {
      kind: "rebase",
      branch: "refactor/shaders",
      onto: "main",
      step: 3,
      total: 8,
    },
    files: [conflicted("src/shaders/water.wgsl"), conflicted("src/render/pipeline.ts")],
  },
  {
    name: "dotfiles",
    folder: "/home/robin/dotfiles",
    group: null,
    branch: "main",
    upstream: null,
    ahead: 0,
    commits: 90,
    files: [file(".config/git/config", null, "modified")],
  },
  {
    name: "Mémoire de fin d’études",
    folder: "/home/robin/Documents/Mémoire de fin d’études",
    group: null,
    branch: "relecture",
    ahead: 1,
    commits: 140,
    files: [
      file("chapitres/03 – méthode.tex", null, "modified"),
      untracked("figures/schéma général.svg"),
      file("bibliographie.bib", "modified", null),
    ],
  },
  { name: "recettes", folder: "/media/usb/recettes", group: null, branch: "main", missing: true, commits: 1 },
  {
    name: "atlas-monorepo",
    folder: "/home/robin/work/atlas-monorepo",
    group: "oss",
    branch: "main",
    commits: 100_000,
    width: 14,
  },
  // One conflict of each kind, described in src/features/conflicts/mockData.ts.
  {
    name: "wayfinder",
    folder: "/home/robin/projects/wayfinder",
    group: "oss",
    branch: "main",
    operation: { kind: "merge", commits: ["develop"] },
    files: [
      ...[
        "src/map/Viewport.ts",
        "src/map/layers.ts",
        "docs/offline.md",
        "src/legacy/tiles.ts",
        "src/util/geo.ts",
        "src/geo/distance.ts",
        "src/lib/geography.ts",
        "src/ui/SidePanel.tsx",
        "assets/marker.png",
        "assets/world.mbtiles",
        "config/current",
        "vendor/proj",
        "data/cities.json",
        // A name that is not UTF-8, as git-core escapes it.
        "docs/r\u0000e9sum\u0000e9.txt",
      ].map((path) => conflicted(path)),
      file("src/map/Tile.ts", "modified", null),
    ],
  },
  // A stash that did not apply cleanly: conflicts, but no operation to continue.
  {
    name: "field-notes",
    folder: "/home/robin/Documents/field-notes",
    group: null,
    branch: "main",
    commits: 60,
    files: [conflicted("notes/ideas.md")],
    lastOperation: "stashApply",
  },
  // Received from someone, and never opened: nothing runs in it before the answer.
  {
    name: "contest-entry",
    folder: "/home/robin/downloads/contest-entry",
    group: null,
    branch: "main",
    commits: 12,
    untrusted: true,
  },
];

const defaults: Settings = {
  interface: {
    mode: "guided",
    theme: "system",
    language: "system",
    reduceMotion: false,
    // The real application starts with false. "?welcome" in the address does too.
    onboarded: true,
    sidebarCollapsed: { guided: false, compact: false, visual: true },
    dismissedTips: [],
    collapsedSections: [],
    views: {},
  },
  fetch: { automatic: true, intervalMinutes: 10, prune: false, refreshSeconds: 60 },
  confirmations: {
    forcePush: true,
    deleteRemoteBranch: true,
    discardChanges: false,
    hardReset: false,
    deleteBranch: false,
    dropStash: false,
  },
  tools: { gitPath: null, editor: null, terminal: null, diffTool: null, mergeTool: null },
  forge: { accounts: [], hosts: {} },
};

const mainBranches = ["main", "develop", "release/4.2"];

/** Commits of `tip` that `other` does not have. Looks at the recent history only. */
export function countOnly(commits: readonly Commit[], tip: string, other: string): number {
  const own = new Set([tip]);
  const theirs = new Set([other]);
  let count = 0;
  for (const { oid, parents } of commits.slice(0, 3000)) {
    for (const seen of [own, theirs]) if (seen.has(oid)) for (const parent of parents) seen.add(parent);
    if (own.has(oid) && !theirs.has(oid)) count++;
  }
  return count;
}

/** The branch checked out comes first in `local`. The others are those labelled in the history, and more. */
function createBranches(repo: RegisteredRepo, seed: RepoSeed, commits: Commit[]): BranchList {
  const byOid = new Map(commits.slice(0, 3000).map((commit) => [commit.oid, commit]));
  const at = (i: number) => (commits[Math.min(i, commits.length - 1)] as Commit).oid;
  const labels = new Map(
    commits.slice(0, 3000).flatMap((commit) => commit.refs.map((ref) => [ref.fullName, commit.oid] as const)),
  );
  const back = (oid: string, steps: number): string => {
    const [parent] = byOid.get(oid)?.parents ?? [];
    return steps === 0 || parent === undefined ? oid : back(parent, steps - 1);
  };
  const tip = (oid: string) => {
    const { subject, author, committer } = byOid.get(oid) as Commit;
    return { oid, subject, authorName: author.name, time: committer.time };
  };
  const current = seed.branch ?? "main";
  const release = labels.get("refs/heads/release/4.2") ?? at(20);
  const remoteTips: Record<string, string> = {
    main: at(9),
    develop: at(6),
    "feat/csv-export": at(13),
    "feat/audit-log": back(at(4), 1),
    "release/4.2": release,
    "renovate/all": at(24),
  };
  const localTips: Record<string, string> = {
    main: remoteTips.main as string,
    develop: back(remoteTips.develop as string, 3),
    "feat/csv-export": remoteTips["feat/csv-export"] as string,
    "feat/audit-log": at(4),
    "fix/session-expiry": at(3),
    "release/4.2": release,
    "chore/deps": at(28),
  };
  for (const [name, oid] of labels) {
    const [, kind, short = ""] = /^refs\/(heads|remotes\/origin)\/(.*)$/.exec(name) ?? [];
    if (kind === "heads") localTips[short] = oid;
    if (kind === "remotes/origin") remoteTips[short] = oid;
  }
  const isPublished = seed.upstream !== null;
  if (!isPublished) for (const name in remoteTips) delete remoteTips[name];
  const upstreamOf = (name: string, isHead: boolean) => {
    const remote = remoteTips[name];
    const isGone = remote === undefined;
    if (isGone && (name !== "chore/deps" || !isPublished)) return null;
    const local = localTips[name] as string;
    return {
      name: `origin/${name}`,
      fullName: `refs/remotes/origin/${name}`,
      remote: "origin",
      gone: isGone,
      ahead: isHead ? (seed.ahead ?? 0) : isGone ? 0 : countOnly(commits, local, remote),
      behind: isHead ? (seed.behind ?? 0) : isGone ? 0 : countOnly(commits, remote, local),
    };
  };
  return {
    local: [...new Set([current, ...mainBranches, ...Object.keys(localTips).sort()])].map((name) => {
      const isHead = name === current;
      return {
        name,
        fullName: `refs/heads/${name}`,
        isHead,
        upstream: upstreamOf(name, isHead),
        worktree: isHead ? repo.path : name === "release/4.2" ? `${repo.path}-release` : null,
        tip: tip(localTips[name] as string),
      };
    }),
    remote: Object.keys(remoteTips).map((name) => ({
      name,
      fullName: `refs/remotes/origin/${name}`,
      remote: "origin",
      isDefault: name === "main",
      tip: tip(remoteTips[name] as string),
    })),
  };
}

/** Puts the names of the branches on the commits they lead to. */
function labelCommits(commits: Commit[], { local, remote }: BranchList): Commit[] {
  const labels = new Map<string, RefLabel[]>();
  const add = (oid: string, label: RefLabel) => labels.set(oid, [...(labels.get(oid) ?? []), label]);
  for (const branch of local) add(branch.tip.oid, refLabel("localBranch", branch.name, branch.isHead));
  for (const branch of remote) add(branch.tip.oid, refLabel("remoteBranch", `origin/${branch.name}`));
  return commits.map((commit) => {
    const added = labels.get(commit.oid);
    if (!added) return commit;
    const known = new Set(commit.refs.map((ref) => ref.fullName));
    return { ...commit, refs: [...commit.refs, ...added.filter((ref) => !known.has(ref.fullName))] };
  });
}

const hoursAgo = (hours: number) => Date.now() - hours * 3_600_000;

let undoCount = 0;
export function undoEntry(operation: string, detail: string | null, createdAt = Date.now()): UndoEntry {
  return {
    id: `undo-${++undoCount}`,
    operation,
    detail,
    createdAt,
    head: createOid(createRandom(undoCount)),
    reverts: null,
    finished: true,
    changedRefs: [],
    changedFiles: 0,
    uncovered: [],
  };
}

export function createMockRepo(repo: RegisteredRepo, seed: RepoSeed, i: number): MockRepo {
  const random = createRandom(1000 + i * 7919);
  const { ahead = 0, behind = 0, files = [] } = seed;
  const branch = seed.branch ?? "main";
  const upstream = seed.upstream === undefined ? `origin/${branch}` : seed.upstream;
  let history: Commit[] | undefined;
  let branches: BranchList | undefined;
  let tags: Tag[] | undefined;
  let stashes: StashEntry[] | undefined;
  const commits = () => {
    if (!history) {
      const count = seed.commits ?? 420;
      history = createHistory({ random, count, branch, upstream, ahead, behind, width: seed.width });
      branches = createBranches(repo, seed, history);
      history = labelCommits(history, branches);
    }
    return history;
  };
  const allBranches = () => {
    commits();
    return branches as BranchList;
  };
  const oidOf = (name: string) => allBranches().local.find((item) => item.name === name)?.tip.oid ?? name;
  const operation = seed.operation && {
    branch: null,
    step: null,
    total: null,
    ...seed.operation,
    commits: seed.operation.commits?.map(oidOf) ?? [],
    onto: seed.operation.onto ? oidOf(seed.operation.onto) : null,
  };
  const { path } = repo;
  const url = `git@git.example.org:${seed.group ?? "robin"}/${path.split("/").at(-1)}.git`;
  return {
    repo,
    summary: {
      branch: {
        // Git detaches HEAD while it rebases.
        name: operation?.kind === "rebase" ? null : branch,
        oid: createOid(createRandom(i + 1)),
        upstream,
        upstreamGone: false,
        ahead,
        behind,
      },
      changes: files.length,
      conflicts: files.filter((item) => item.conflict !== null).length,
      stashCount: i === 0 ? 2 : 0,
      operations: operation ? [operation] : [],
      lastFetchedAt: upstream ? Date.now() - (4 + i * 37) * 60_000 : null,
    },
    info: {
      worktree: path,
      gitDir: `${path}/.git`,
      commonDir: `${path}/.git`,
      isBare: false,
      isShallow: seed.name === "harbor-infra",
      isLinkedWorktree: false,
      objectFormat: "sha1",
      refFormat: "files",
    },
    remotes: upstream
      ? [
          {
            name: "origin",
            urls: [url],
            pushUrls: [],
            fetchRefspecs: ["+refs/heads/*:refs/remotes/origin/*"],
          },
        ]
      : [],
    files: [...files],
    get commits() {
      return commits();
    },
    set commits(list) {
      history = list;
    },
    get branches() {
      return allBranches();
    },
    set branches(list) {
      branches = list;
    },
    get tags() {
      tags ??= commits().flatMap((commit) =>
        commit.refs
          .filter((ref) => ref.kind === "tag")
          .map(({ name }) => {
            // Versions are annotated, half of them signed. Other names, such as "stable", are lightweight.
            const isVersion = /^v\d/.test(name);
            const isSigned = random.next() < 0.5;
            const annotation = { oid: createOid(random), taggerName: commit.author.name, isSigned };
            return {
              name,
              fullName: `refs/tags/${name}`,
              target: commit.oid,
              annotation: isVersion ? annotation : null,
              subject: isVersion ? `Version ${name.slice(1)}` : commit.subject,
              time: commit.committer.time,
            };
          }),
      );
      return tags;
    },
    set tags(list) {
      tags = list;
    },
    get stashes() {
      if (stashes) return stashes;
      const stash = (index: number, base: number, message: string, hours: number) => ({
        index,
        oid: createOid(createRandom(900 + index)),
        message,
        branch: index === 0 ? branch : "develop",
        base: (commits()[base] as Commit).oid,
        time: Math.floor(hoursAgo(hours) / 1000),
        hasUntracked: index === 0,
      });
      // Only the first repository starts with stashes.
      stashes =
        i > 0
          ? []
          : [stash(0, 0, `On ${branch}: sliding window`, 2), stash(1, 7, "On develop: local TLS setup", 190)];
      return stashes;
    },
    set stashes(list) {
      stashes = list;
    },
    undo: seed.lastOperation ? [undoEntry(seed.lastOperation, null, hoursAgo(1))] : [],
    redo: [],
    reverted: [],
    restores: new Map(),
  };
}

export function createMockState(): MockState {
  const repos = new Map<string, MockRepo>();
  // Copies, because handlers change what they find here.
  structuredClone(seeds).forEach((seed, i) => {
    const repo: RegisteredRepo = {
      id: `repo-${i + 1}`,
      name: seed.name,
      path: seed.folder,
      kind: "normal",
      groupId: seed.group,
      parentId: null,
      missing: seed.missing ?? false,
      trusted: !seed.untrusted,
      lastOpenedAt: null,
      lastView: null,
    };
    repos.set(repo.id, createMockRepo(repo, seed, i));
  });
  return {
    registry: {
      groups: [
        { id: "client", name: "Harbor", collapsed: false },
        { id: "oss", name: "Open source", collapsed: false },
      ],
      repositories: [...repos.values()].map(({ repo }) => repo),
      openTabs: ["repo-1", "repo-2"],
      activeTab: "repo-1",
      trustedFolders: [...repos.values()].flatMap(({ repo }) => (repo.trusted ? [repo.path] : [])),
    },
    settings: structuredClone(defaults),
    repos,
  };
}
