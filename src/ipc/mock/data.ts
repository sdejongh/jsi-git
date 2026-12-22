import type { Commit } from "@/bindings/Commit";
import type { StashEntry as LogStash } from "@/bindings/StashEntry";
import type {
  Branch,
  ChangeKind,
  OperationState,
  Registry,
  RepoDetails,
  RepoSummary,
  StashEntry,
  StatusEntry,
  TagInfo,
  UndoEntry,
} from "../types";
import { createHistory, createOid, createRandom, type Random } from "./history";

/** Everything the mock backend knows about one repository. */
export interface MockRepo {
  summary: RepoSummary;
  details: RepoDetails;
  status: StatusEntry[];
  branches: Branch[];
  tags: TagInfo[];
  stashes: (StashEntry & LogStash)[];
  /** Newest first. Made when first read: one repository has 100,000. */
  commits: Commit[];
  undo: UndoEntry[];
  redo: UndoEntry[];
}

export interface MockState {
  registry: Registry;
  repos: Map<string, MockRepo>;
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
  /** Side branches open at once. */
  width?: number;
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

const iso = (commit: Commit) => new Date(commit.committer.time * 1000).toISOString();

function createBranches(random: Random, summary: RepoSummary, commits: Commit[]): Branch[] {
  const at = (i: number) => commits[Math.min(i, commits.length - 1)] as Commit;
  const make = (name: string, commit: Commit, extra: Partial<Branch> = {}): Branch => ({
    name,
    fullName: extra.remote ? `refs/remotes/${name}` : `refs/heads/${name}`,
    remote: null,
    upstream: null,
    upstreamGone: false,
    ahead: 0,
    behind: 0,
    current: false,
    sha: commit.oid,
    subject: commit.subject,
    committedAt: iso(commit),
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
    let history: Commit[] | undefined;
    const commits = () => {
      history ??= createHistory({
        random,
        count,
        branch,
        upstream,
        ahead,
        behind,
        width: seed.width,
      });
      return history;
    };
    const status = seed.status ?? [];
    const summary: RepoSummary = {
      id: `repo-${i + 1}`,
      name: seed.name,
      path: seed.folder,
      groupId: seed.group,
      branch,
      headSha: createOid(createRandom(i + 1)),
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
    let branches: Branch[] | undefined;
    repos.set(summary.id, {
      summary,
      details: {
        remotes: upstream ? [{ name: "origin", fetchUrl: url, pushUrl: url }] : [],
        defaultBranch: "main",
        commitCount: count,
        objectsSize: count * 21_400,
        objectFormat: "sha1",
        shallow: seed.name === "harbor-infra",
        userName: "Robin Mercier",
        userEmail: "robin@example.org",
      },
      status,
      get commits() {
        return commits();
      },
      get branches() {
        branches ??= createBranches(createRandom(i + 500), summary, commits());
        return branches;
      },
      get tags() {
        return commits().flatMap((commit) =>
          commit.refs
            .filter((ref) => ref.kind === "tag")
            .map((ref) => ({ name: ref.name, sha: commit.oid, annotated: true, createdAt: iso(commit) })),
        );
      },
      get stashes() {
        if (i !== 0) return [];
        const list = commits();
        const stash = (index: number, base: number, message: string, hoursAgo: number) => {
          const oid = createOid(createRandom(900 + index));
          const createdAt = at(hoursAgo);
          return {
            index,
            oid,
            sha: oid,
            message,
            branch: index === 0 ? branch : "develop",
            base: (list[base] as Commit).oid,
            time: Math.floor(Date.parse(createdAt) / 1000),
            createdAt,
            hasUntracked: index === 0,
          };
        };
        return [
          stash(0, 0, `On ${branch}: sliding window`, 2),
          stash(1, 7, "On develop: local TLS setup", 190),
        ];
      },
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
