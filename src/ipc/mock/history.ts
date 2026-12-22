/**
 * Fake histories in the shape of the backend: commits, the lanes of the graph (a port of
 * crates/git-core/src/graph.rs), and deterministic content for each commit.
 */
import type { Commit } from "@/bindings/Commit";
import type { DiffHunk } from "@/bindings/DiffHunk";
import type { DiffLine } from "@/bindings/DiffLine";
import type { FileChange } from "@/bindings/FileChange";
import type { GraphLine } from "@/bindings/GraphLine";
import type { GraphRow } from "@/bindings/GraphRow";
import type { GraphState } from "@/bindings/GraphState";
import type { RefLabel } from "@/bindings/RefLabel";

/** A small seeded generator, so the same data comes back at every start. */
export function createRandom(seed: number) {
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
export type Random = ReturnType<typeof createRandom>;

export function createOid(random: Random): string {
  let oid = "";
  for (let i = 0; i < 5; i++) oid += random.int(0x1_0000_0000).toString(16).padStart(8, "0");
  return oid;
}

const seedOf = (text: string) => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
};

const people = [
  { name: "Inès Marchal", email: "ines@example.org", utcOffset: 60 },
  { name: "Tomasz Wrona", email: "tomasz@example.org", utcOffset: 60 },
  { name: "Priya Raman", email: "priya@example.org", utcOffset: 330 },
  { name: "Robin Mercier", email: "robin@example.org", utcOffset: 60 },
  { name: "Oluwaseun Ade", email: "seun@example.org", utcOffset: 0 },
  { name: "Mei-Ling Sato", email: "mei@example.org", utcOffset: 540 },
  { name: "Renovate", email: "bot@example.org", utcOffset: 0 },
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

export function refLabel(kind: RefLabel["kind"], name: string, isHead = false): RefLabel {
  const prefix = {
    head: "",
    localBranch: "refs/heads/",
    remoteBranch: "refs/remotes/",
    tag: "refs/tags/",
  }[kind];
  return { kind, name, fullName: `${prefix}${name}`, isHead };
}

export interface HistoryOptions {
  random: Random;
  count: number;
  /** The branch checked out, on the main line. */
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** How many side branches may be open at once. */
  width?: number;
}

/** Grows a history from oldest to newest, with side branches that merge back. Newest first. */
export function createHistory(options: HistoryOptions): Commit[] {
  const { random, count, branch, upstream, ahead, behind, width = 4 } = options;
  const commits: { oid: string; parents: string[]; subject: string; author: number }[] = [];
  const side: { tip: string; name: string }[] = [];
  const add = (parents: string[], subject = random.pick(subjects)) => {
    const oid = createOid(random);
    commits.push({ oid, parents, subject, author: random.int(people.length) });
    return oid;
  };
  let main = add([], "Initial commit");
  while (commits.length < count) {
    const roll = random.next();
    if (roll < 0.14 && side.length < width) {
      side.push({ tip: add([main]), name: `feat/${random.pick(topics)}-${commits.length % 97}` });
    } else if (roll < 0.46 && side.length > 0) {
      const target = random.pick(side);
      target.tip = add([target.tip]);
    } else if (roll < 0.585 && side.length > 0) {
      // Once in a while two branches come back at once: an octopus merge.
      const octopus = side.length > 1 && (roll > 0.575 || (commits.length > count - 40 && side.length > 2));
      const merged = side.splice(random.int(side.length - (octopus ? 1 : 0)), octopus ? 2 : 1);
      main = add(
        [main, ...merged.map((entry) => entry.tip)],
        `Merge ${octopus ? "branches" : "branch"} ${merged.map((entry) => `'${entry.name}'`).join(" and ")}`,
      );
    } else {
      main = add([main]);
    }
  }
  // The remote part comes first so that the two sides are drawn as a fork.
  let remote = main;
  for (let i = 0; i < behind; i++) remote = add([remote]);
  let local = main;
  for (let i = 0; i < ahead; i++) local = add([local]);

  const refs = new Map<string, RefLabel[]>();
  const label = (oid: string, ref: RefLabel) => refs.set(oid, [...(refs.get(oid) ?? []), ref]);
  label(local, refLabel("localBranch", branch, true));
  if (upstream) label(remote, refLabel("remoteBranch", upstream));
  side.forEach((entry, i) => {
    label(
      entry.tip,
      i % 2 ? refLabel("remoteBranch", `origin/${entry.name}`) : refLabel("localBranch", entry.name),
    );
  });
  const merges = commits.filter((commit) => commit.parents.length > 1).slice(-12);
  const crowded = merges.at(-2);
  if (crowded) {
    label(crowded.oid, refLabel("localBranch", "release/4.2"));
    label(crowded.oid, refLabel("remoteBranch", "origin/release/4.2"));
    label(crowded.oid, refLabel("localBranch", "hotfix/session-expiry"));
    label(crowded.oid, refLabel("tag", "v2.9.0"));
    label(crowded.oid, refLabel("tag", "stable"));
  }
  merges
    .filter((_, i) => i % 3 === 0)
    .forEach((commit, i) => {
      label(commit.oid, refLabel("tag", `v2.${i + 4}.0`));
    });

  commits.reverse();
  let time = Math.floor(Date.now() / 1000) - 22 * 60;
  // Spread over at most eight years, however many commits there are.
  const step = Math.min(13 * 3600, (8 * 365 * 86_400) / count);
  return commits.map(({ author, ...commit }) => {
    const person = { ...(people[author] as (typeof people)[number]), time };
    time -= Math.round(step * (0.05 + random.next() * 1.9));
    return { ...commit, author: person, committer: person, refs: refs.get(commit.oid) ?? [] };
  });
}

/** `GraphState::push` of git-core, so that the mock draws what the backend will. */
export function pushGraph(state: GraphState, oid: string, parents: readonly string[]): GraphRow {
  const { lanes } = state;
  const line = (lane: number, color: number): GraphLine => ({ lane, color });
  const freeLane = () => {
    const free = lanes.indexOf(null);
    return free === -1 ? lanes.length : free;
  };
  const incoming: GraphLine[] = [];
  const passing: GraphLine[] = [];
  for (const [index, slot] of lanes.entries()) {
    if (!slot) continue;
    if (slot.oid === oid) {
      incoming.push(line(index, slot.color));
      lanes[index] = null;
    } else {
      passing.push(line(index, slot.color));
    }
  }
  const lane = incoming[0]?.lane ?? freeLane();
  const color = incoming[0]?.color ?? state.nextColor++;
  const outgoing: GraphLine[] = [];
  parents.forEach((parent, rank) => {
    if (parents.indexOf(parent) < rank) return;
    const existing = rank === 0 ? -1 : lanes.findIndex((slot) => slot?.oid === parent);
    if (existing !== -1) {
      outgoing.push(line(existing, (lanes[existing] as { color: number }).color));
      return;
    }
    const target = rank === 0 ? lane : freeLane();
    const used = rank === 0 ? color : state.nextColor++;
    while (lanes.length < target) lanes.push(null);
    lanes[target] = { oid: parent, color: used };
    outgoing.push(line(target, used));
  });
  while (lanes.length > 0 && !lanes.at(-1)) lanes.pop();
  return { lane, color, incoming, outgoing, passing };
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
  "assets/logo final.png",
];

const fileKinds = ["modified", "modified", "modified", "added", "deleted", "renamed"] as const;

export interface MadeCommit {
  files: FileChange[];
  /** Without them, they are invented too. */
  body?: string;
  hunks?: Map<string, DiffHunk[]>;
}

/** Commits made in this session. The content of the others is invented when asked for. */
const made = new Map<string, MadeCommit>();
export const recordCommit = (oid: string, commit: MadeCommit) => made.set(oid, commit);
export const isMade = (oid: string) => made.has(oid);

/** The files a commit changed, always the same for a commit. */
export function filesOf(oid: string): FileChange[] {
  const own = made.get(oid);
  if (own) return own.files;
  const random = createRandom(seedOf(oid));
  const paths = changedPaths.filter(() => random.next() < 0.28);
  return (paths.length > 0 ? paths : ["src/config.rs"]).map((path) => {
    const change = path.endsWith(".png") ? "modified" : random.pick(fileKinds);
    const binary = path.endsWith(".png");
    return {
      path,
      originalPath: change === "renamed" ? path.replace(/([^/]+)$/, "old_$1") : null,
      change,
      oldMode: change === "added" ? null : "100644",
      newMode: change === "deleted" ? null : "100644",
      oldOid: change === "added" ? null : createOid(random),
      newOid: change === "deleted" ? null : createOid(random),
      additions: binary ? null : change === "deleted" ? 0 : 1 + random.int(70),
      deletions: binary ? null : change === "added" ? 0 : random.int(40),
      isSubmodule: false,
    };
  });
}

const code = [
  "pub fn check(&self, key: &ApiKey) -> Result<(), RetryAfter> {",
  "    let limit = self.limits.for_key(key);",
  "    bucket.refill(self.clock.now(), limit);",
  "    bucket.take().ok_or_else(|| RetryAfter(bucket.next_token(limit)))",
  "    let seconds = delay.as_secs().max(1);",
  "    return Err(TooManyRequests { seconds }.into());",
  "    Ok(next.run(request).await)",
  "}",
];

/** A plausible hunk about `path` in `oid`. */
export function hunksOf(oid: string, path: string, start = 12): DiffHunk[] {
  const own = made.get(oid);
  if (own?.hunks) return own.hunks.get(path) ?? [];
  const random = createRandom(seedOf(`${oid}:${path}`));
  let oldLine = start;
  let newLine = start;
  const lines: DiffLine[] = Array.from({ length: 9 }, (_, i) => {
    const kind = i < 3 || i > 6 ? "context" : i < 5 ? "deleted" : "added";
    return {
      kind,
      oldLine: kind === "added" ? null : oldLine++,
      newLine: kind === "deleted" ? null : newLine++,
      text: random.pick(code),
      ending: "lf",
      changed: [],
    };
  });
  return [
    {
      oldStart: start,
      oldCount: oldLine - start,
      newStart: start,
      newCount: newLine - start,
      heading: "impl RateLimiter",
      lines,
    },
  ];
}

export function bodyOf(commit: Commit): string {
  const own = made.get(commit.oid);
  if (own?.body !== undefined) return own.body;
  if (commit.parents.length > 1 || seedOf(commit.oid) % 3 === 0) return "";
  return "The previous version counted requests per minute, so a client could send twice the limit across the boundary. A bucket that refills continuously has no boundary.\n\nRefs: HRB-214";
}

export { seedOf };
