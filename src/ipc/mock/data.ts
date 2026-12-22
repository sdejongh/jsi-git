import type {
  Branch,
  ChangeKind,
  CommitRow,
  FileChange,
  GraphEdge,
  OperationState,
  Person,
  RefLabel,
  Registry,
  RepoDetails,
  RepoSummary,
  StashEntry,
  StatusEntry,
  TagInfo,
  UndoEntry,
} from "../types";

/** Everything the mock backend knows about one repository. */
export interface MockRepo {
  summary: RepoSummary;
  details: RepoDetails;
  status: StatusEntry[];
  branches: Branch[];
  tags: TagInfo[];
  stashes: StashEntry[];
  commits: CommitRow[];
  undo: UndoEntry[];
  redo: UndoEntry[];
}

export interface MockState {
  registry: Registry;
  repos: Map<string, MockRepo>;
}

/** A small seeded generator, so the same data comes back at every start. */
function createRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
  };
}
type Random = ReturnType<typeof createRandom>;

const people: Person[] = [
  { name: "Inès Marchal", email: "ines@example.org" },
  { name: "Tomasz Wrona", email: "tomasz@example.org" },
  { name: "Priya Raman", email: "priya@example.org" },
  { name: "Robin Mercier", email: "robin@example.org" },
  { name: "Oluwaseun Ade", email: "seun@example.org" },
  { name: "Mei-Ling Sato", email: "mei@example.org" },
  { name: "Renovate", email: "bot@example.org" },
];

const subjects = [
  "fix: return 429 with a Retry-After header",
  "feat: token bucket per API key",
  "refactor: extract the retry policy",
  "test: cover the expired session path",
  "docs: explain how to run the migrations",
  "chore: bump sqlx to 0.9",
  "fix: trim trailing slashes before matching routes",
  "feat: export invoices as CSV",
  "perf: stream large responses instead of buffering",
  "fix: keep the cursor when the page is refreshed",
  "feat: dark theme for the status page",
  "refactor: move validation out of the handlers",
  "ci: cache the cargo registry",
  "fix: do not log request bodies",
  "test: replay the failing webhook",
  "feat: soft-delete projects for thirty days",
  "chore: drop support for Node 20",
  "fix: handle repositories with spaces in their path",
  "docs: fix the example in the README",
  "feat: search by commit author",
  "fix: race when two workers claim the same job",
  "refactor: rename Account to Workspace",
  "style: apply the new formatter",
  "feat: webhooks for deployment events",
];

const topics = [
  "rate-limits",
  "csv-export",
  "dark-theme",
  "retry-policy",
  "audit-log",
  "sso",
  "search",
  "webhooks",
];

function createSha(random: Random): string {
  return Array.from({ length: 40 }, () => random.int(16).toString(16)).join("");
}

interface HistoryOptions {
  random: Random;
  count: number;
  /** Refs to place: name of the branch on the main line, then others on recent side branches. */
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
}

/** Grows a history from oldest to newest, with side branches that merge back, then lays it out. */
function createHistory({ random, count, branch, upstream, ahead, behind }: HistoryOptions): CommitRow[] {
  interface Raw {
    sha: string;
    parents: string[];
    subject: string;
    author: Person;
  }
  const commits: Raw[] = [];
  let main = "";
  const side: { tip: string; name: string }[] = [];
  const add = (parents: string[], subject = random.pick(subjects)) => {
    const sha = createSha(random);
    commits.push({ sha, parents, subject, author: random.pick(people) });
    return sha;
  };
  main = add([], "Initial commit");
  while (commits.length < count) {
    const roll = random.next();
    if (roll < 0.14 && side.length < 4) {
      side.push({ tip: add([main]), name: `feat/${random.pick(topics)}` });
    } else if (roll < 0.46 && side.length > 0) {
      const target = random.pick(side);
      target.tip = add([target.tip]);
    } else if (roll < 0.58 && side.length > 0) {
      const [merged] = side.splice(random.int(side.length), 1);
      if (merged) main = add([main, merged.tip], `Merge branch '${merged.name}'`);
    } else {
      main = add([main]);
    }
  }
  const remoteTip = main;
  let localTip = main;
  // The remote part comes first so that the two sides are drawn as a fork.
  let remote = remoteTip;
  for (let i = 0; i < behind; i++) remote = add([remote]);
  for (let i = 0; i < ahead; i++) localTip = add([localTip]);

  const refs = new Map<string, RefLabel[]>();
  const label = (sha: string, ref: RefLabel) => refs.set(sha, [...(refs.get(sha) ?? []), ref]);
  label(localTip, { kind: "head", name: branch });
  if (upstream) label(remote, { kind: "remoteBranch", name: upstream });
  side.forEach((entry, i) => {
    label(entry.tip, {
      kind: i % 2 ? "remoteBranch" : "branch",
      name: i % 2 ? `origin/${entry.name}` : entry.name,
    });
  });
  const mainLine = commits.filter((commit) => commit.parents.length === 2);
  mainLine
    .slice(-9)
    .filter((_, i) => i % 3 === 0)
    .forEach((commit, i) => {
      label(commit.sha, { kind: "tag", name: `v2.${i + 4}.0` });
    });

  commits.reverse();
  let time = Date.now() - 22 * 60_000;
  return layoutGraph(
    commits.map((commit) => {
      const authoredAt = new Date(time).toISOString();
      time -= (0.2 + random.next() * random.next() * 26) * 3_600_000;
      return { ...commit, authoredAt, refs: refs.get(commit.sha) ?? [] };
    }),
  );
}

/** Assigns lanes, newest first. The Rust side will do this page by page. */
export function layoutGraph(commits: Omit<CommitRow, "lane" | "color" | "edges">[]): CommitRow[] {
  const lanes: ({ sha: string; color: number } | null)[] = [];
  let colors = 0;
  const claim = (sha: string): number => {
    const known = lanes.findIndex((lane) => lane?.sha === sha);
    if (known !== -1) return known;
    const free = lanes.indexOf(null);
    const index = free === -1 ? lanes.length : free;
    lanes[index] = { sha, color: colors++ % 8 };
    return index;
  };
  return commits.map((commit, i) => {
    const lane = claim(commit.sha);
    const color = lanes[lane]?.color ?? 0;
    const passing = lanes.map((slot, index) => (index === lane ? null : slot));
    lanes[lane] = null;
    const [first, ...others] = commit.parents;
    const targets: { index: number; color: number }[] = [];
    if (first !== undefined) {
      const known = lanes.findIndex((slot) => slot?.sha === first);
      if (known === -1) lanes[lane] = { sha: first, color };
      targets.push({ index: known === -1 ? lane : known, color });
    }
    for (const parent of others) {
      const index = claim(parent);
      targets.push({ index, color: lanes[index]?.color ?? 0 });
    }
    const nextSha = commits[i + 1]?.sha;
    const land = (index: number) =>
      lanes[index]?.sha === nextSha ? lanes.findIndex((l) => l?.sha === nextSha) : index;
    const edges: GraphEdge[] = [
      ...passing.flatMap((slot, index) =>
        slot ? [{ from: index, to: land(index), color: slot.color }] : [],
      ),
      ...targets.map((target) => ({ from: lane, to: land(target.index), color: target.color })),
    ];
    return { ...commit, lane, color, edges };
  });
}

function entry(
  path: string,
  index: ChangeKind | null,
  worktree: ChangeKind | null,
  additions: number | null = null,
  deletions: number | null = null,
  extra: Partial<StatusEntry> = {},
): StatusEntry {
  return { path, origPath: null, index, worktree, conflicted: false, additions, deletions, ...extra };
}

interface RepoSeed {
  name: string;
  folder: string;
  group: string | null;
  branch?: string;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  status?: StatusEntry[];
  operation?: OperationState;
  /** Without an operation in progress. */
  conflicts?: number;
  commits?: number;
  missing?: boolean;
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
    status: [
      entry("src/middleware/rate_limit.rs", "modified", null, 48, 12),
      entry("src/middleware/mod.rs", "modified", null, 2, 0),
      entry("tests/rate_limit.rs", "added", null, 86, 0),
      entry("src/config.rs", null, "modified", 9, 3),
      entry("src/routes/session.rs", "modified", "modified", 14, 6),
      entry("docs/limits.md", null, "untracked", 31, 0),
      entry("src/legacy/throttle.rs", null, "deleted", 0, 120),
      entry("fixtures/accès refusé.json", null, "untracked", 8, 0),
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
      source: "release/4.2",
      target: "main",
      step: null,
      total: null,
      conflicts: 2,
    },
    status: [
      entry("src/pages/Billing.tsx", null, "modified", 22, 19, { conflicted: true }),
      entry("package.json", null, "modified", 3, 3, { conflicted: true }),
      entry("src/pages/Invoices.tsx", "modified", null, 40, 8),
      entry("src/lib/money.ts", "added", null, 27, 0),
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
    status: [entry("docs/STATUS.md", null, "modified", 6, 2)],
  },
  { name: "tiny-diff", folder: "/home/robin/projects/tiny-diff", group: "oss", branch: "main" },
  {
    name: "lume",
    folder: "/home/robin/projects/lume",
    group: "oss",
    branch: "refactor/shaders",
    operation: {
      kind: "rebase",
      source: "main",
      target: "refactor/shaders",
      step: 3,
      total: 8,
      conflicts: 2,
    },
    status: [
      entry("src/shaders/water.wgsl", null, "modified", 6, 2, { conflicted: true }),
      entry("src/render/pipeline.ts", null, "modified", 2, 0, { conflicted: true }),
    ],
  },
  {
    name: "dotfiles",
    folder: "/home/robin/dotfiles",
    group: null,
    branch: "main",
    upstream: null,
    ahead: 0,
    commits: 90,
    status: [entry(".config/git/config", null, "modified", 3, 1)],
  },
  {
    name: "Mémoire de fin d’études",
    folder: "/home/robin/Documents/Mémoire de fin d’études",
    group: null,
    branch: "relecture",
    ahead: 1,
    commits: 140,
    status: [
      entry("chapitres/03 – méthode.tex", null, "modified", 18, 4),
      entry("figures/schéma général.svg", null, "untracked"),
      entry("bibliographie.bib", "modified", null, 12, 0),
    ],
  },
  { name: "recettes", folder: "/media/usb/recettes", group: null, branch: "main", missing: true, commits: 1 },
  // One conflict of each kind, described in src/features/conflicts/mockData.ts.
  {
    name: "atlas",
    folder: "/home/robin/projects/atlas",
    group: "oss",
    branch: "main",
    operation: {
      kind: "merge",
      source: "develop",
      target: "main",
      step: null,
      total: null,
      conflicts: 14,
    },
    status: [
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
      ].map((path) => entry(path, null, "modified", null, null, { conflicted: true })),
      entry("src/map/Tile.ts", "modified", null, 12, 4),
    ],
  },
  // A stash that did not apply cleanly: conflicts, but no operation to continue.
  {
    name: "field-notes",
    folder: "/home/robin/Documents/field-notes",
    group: null,
    branch: "main",
    commits: 60,
    conflicts: 1,
    status: [entry("notes/ideas.md", null, "modified", 2, 1, { conflicted: true })],
  },
];

function createBranches(random: Random, summary: RepoSummary, commits: CommitRow[]): Branch[] {
  const at = (i: number) => commits[Math.min(i, commits.length - 1)] as CommitRow;
  const make = (name: string, commit: CommitRow, extra: Partial<Branch> = {}): Branch => ({
    name,
    fullName: extra.remote ? `refs/remotes/${name}` : `refs/heads/${name}`,
    remote: null,
    upstream: null,
    upstreamGone: false,
    ahead: 0,
    behind: 0,
    current: false,
    sha: commit.sha,
    subject: commit.subject,
    committedAt: commit.authoredAt,
    ...extra,
  });
  const current = summary.branch ?? "main";
  const names = [
    "main",
    "develop",
    "feat/csv-export",
    "feat/audit-log",
    "fix/session-expiry",
    "release/4.2",
    "chore/deps",
  ];
  const local = [...new Set([current, ...names])].map((name, i) => {
    if (name === current) {
      const { upstream, ahead, behind } = summary;
      return make(name, at(0), { current: true, upstream, ahead, behind });
    }
    return make(name, at(3 + i * 4 + random.int(6)), {
      upstream: name === "fix/session-expiry" ? null : `origin/${name}`,
      upstreamGone: name === "chore/deps",
      ahead: name === "feat/audit-log" ? 1 : 0,
      behind: name === "develop" ? 4 : 0,
    });
  });
  const remote = ["main", "develop", "feat/csv-export", "feat/audit-log", "release/4.2", "renovate/all"].map(
    (name, i) => make(`origin/${name}`, at(2 + i * 5), { remote: "origin" }),
  );
  return [...local, ...remote];
}

export function createMockState(): MockState {
  const repos = new Map<string, MockRepo>();
  // Copies, because handlers change what they find here.
  structuredClone(seeds).forEach((seed, i) => {
    const random = createRandom(1000 + i * 7919);
    const branch = seed.branch ?? "main";
    const upstream = seed.upstream === undefined ? `origin/${branch}` : seed.upstream;
    const ahead = seed.ahead ?? 0;
    const behind = seed.behind ?? 0;
    const count = seed.commits ?? 420;
    const commits = createHistory({ random, count, branch, upstream, ahead, behind });
    const status = seed.status ?? [];
    const summary: RepoSummary = {
      id: `repo-${i + 1}`,
      name: seed.name,
      path: seed.folder,
      groupId: seed.group,
      branch,
      headSha: commits.find((commit) => commit.refs.some((ref) => ref.kind === "head"))?.sha ?? null,
      upstream,
      ahead,
      behind,
      changes: status.length,
      conflicts: seed.operation?.conflicts ?? seed.conflicts ?? 0,
      operation: seed.operation ?? null,
      lastFetch: upstream ? new Date(Date.now() - (4 + i * 37) * 60_000).toISOString() : null,
      missing: seed.missing ?? false,
      bare: false,
    };
    const url = `git@git.example.org:${seed.group ?? "robin"}/${seed.folder.split("/").at(-1)}.git`;
    repos.set(summary.id, {
      summary,
      details: {
        remotes: upstream ? [{ name: "origin", fetchUrl: url, pushUrl: url }] : [],
        defaultBranch: "main",
        commitCount: commits.length,
        objectsSize: commits.length * 21_400,
        objectFormat: "sha1",
        shallow: seed.name === "harbor-infra",
        userName: "Robin Mercier",
        userEmail: "robin@example.org",
      },
      status,
      branches: createBranches(random, summary, commits),
      tags: commits.flatMap((commit) =>
        commit.refs
          .filter((ref) => ref.kind === "tag")
          .map((ref) => ({ name: ref.name, sha: commit.sha, annotated: true, createdAt: commit.authoredAt })),
      ),
      stashes:
        i === 0
          ? [
              { index: 0, sha: createSha(random), message: "WIP: sliding window", createdAt: at(26) },
              {
                index: 1,
                sha: createSha(random),
                message: "On develop: local TLS setup",
                createdAt: at(190),
              },
            ]
          : [],
      commits,
      undo: i === 0 ? [{ id: "u1", label: "Reset feat/rate-limits to a81f0c2", createdAt: at(1) }] : [],
      redo: [],
    });
  });
  return {
    registry: {
      groups: [
        { id: "client", name: "Harbor" },
        { id: "oss", name: "Open source" },
      ],
      repos: [...repos.values()].map((repo) => repo.summary),
    },
    repos,
  };
}

function at(hoursAgo: number): string {
  return new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
}

const changedPaths = [
  "src/middleware/rate_limit.rs",
  "src/routes/session.rs",
  "src/routes/mod.rs",
  "src/config.rs",
  "src/jobs/worker.rs",
  "tests/session.rs",
  "docs/limits.md",
  "Cargo.toml",
  "Cargo.lock",
  "migrations/0042_api_keys.sql",
];

export function createFileChanges(sha: string): FileChange[] {
  const random = createRandom(Number.parseInt(sha.slice(0, 8), 16));
  const kinds: ChangeKind[] = ["modified", "modified", "modified", "added", "deleted", "renamed"];
  const paths = changedPaths.filter(() => random.next() < 0.4);
  return (paths.length > 0 ? paths : ["src/config.rs"]).map((path) => {
    const kind = random.pick(kinds);
    return {
      path,
      origPath: kind === "renamed" ? path.replace("src/", "src/old/") : null,
      kind,
      additions: kind === "deleted" ? 0 : 1 + random.int(70),
      deletions: kind === "added" ? 0 : random.int(40),
    };
  });
}

export function createDiff(path: string): string {
  if (path.endsWith(".rs")) {
    return `diff --git a/${path} b/${path}
index 3f1c9a2..a81f0c2 100644
--- a/${path}
+++ b/${path}
@@ -12,14 +12,21 @@ use crate::config::Limits;
 pub struct RateLimiter {
     buckets: DashMap<ApiKey, Bucket>,
-    per_minute: u32,
+    limits: Arc<Limits>,
+    clock: Clock,
 }
 
 impl RateLimiter {
-    pub fn check(&self, key: &ApiKey) -> bool {
-        self.buckets.entry(key.clone()).or_default().take()
+    /// Takes one token, or says how long to wait for the next one.
+    pub fn check(&self, key: &ApiKey) -> Result<(), RetryAfter> {
+        let limit = self.limits.for_key(key);
+        let mut bucket = self.buckets.entry(key.clone()).or_insert_with(|| Bucket::full(limit));
+        bucket.refill(self.clock.now(), limit);
+        bucket.take().ok_or_else(|| RetryAfter(bucket.next_token(limit)))
     }
 }
@@ -48,7 +55,9 @@ async fn middleware(State(limiter): State<RateLimiter>, request: Request, next: Next)
     let key = ApiKey::from_headers(request.headers())?;
-    if !limiter.check(&key) {
-        return Err(StatusCode::TOO_MANY_REQUESTS.into());
+    if let Err(RetryAfter(delay)) = limiter.check(&key) {
+        let seconds = delay.as_secs().max(1);
+        return Err(TooManyRequests { seconds }.into());
     }
     Ok(next.run(request).await)
 }
`;
  }
  return `diff --git a/${path} b/${path}
index 77c0e11..0d9be42 100644
--- a/${path}
+++ b/${path}
@@ -1,6 +1,8 @@
 # Limits
 
-Each key may send 60 requests per minute.
+Each API key has its own bucket. The size of the bucket is the burst it allows,
+and the refill rate is the sustained rate.
 
 When a request is refused, the response carries a Retry-After header.
+Clients should wait that long before trying again.
`;
}
