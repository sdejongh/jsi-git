/**
 * The files of the fake repositories, as any revision has them. Shared by the mocks of the views that read
 * files: tree, blame and search. Paths hold what git allows: spaces, line breaks, bytes that are not UTF-8.
 */
import type { Commit } from "@/bindings/Commit";
import type { TreeEntryKind } from "@/bindings/TreeEntryKind";
import type { RepoId } from "../types";
import { mockError } from "./core";
import { mockRepo } from "./handlers";

export interface MockFile {
  kind: Exclude<TreeEntryKind, "directory">;
  /** Null for a file whose content is only bytes. */
  text: string | null;
  size?: number;
  mime?: string;
  lfs?: boolean;
}

const code = (path: string, body: string): [string, MockFile] => [path, { kind: "file", text: body }];

const rateLimit = `use std::{collections::HashMap, time::Instant};

use crate::config::Limits;

/// One bucket per client, refilled as time passes.
pub struct RateLimiter {
    limits: Limits,
    buckets: HashMap<String, Bucket>,
}

struct Bucket {
    tokens: f64,
    seen: Instant,
}

impl RateLimiter {
    pub fn new(limits: Limits) -> Self {
        Self { limits, buckets: HashMap::new() }
    }

    /// Whether the request of this client can go on now.
    pub fn allow(&mut self, client: &str, now: Instant) -> bool {
        let limits = &self.limits;
        let bucket = self.buckets.entry(client.to_owned()).or_insert(Bucket {
            tokens: limits.burst,
            seen: now,
        });
        let elapsed = now.duration_since(bucket.seen).as_secs_f64();
        bucket.tokens = (bucket.tokens + elapsed * limits.per_second).min(limits.burst);
        bucket.seen = now;
        if bucket.tokens < 1.0 {
            return false;
        }
        bucket.tokens -= 1.0;
        true
    }
}
`;

const logo = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect x="16" y="16" width="208" height="128" rx="14" fill="none" stroke="#0b6e7f" stroke-width="8"/><circle cx="120" cy="80" r="40" fill="#0b6e7f"/></svg>
`;

/** 50,000 lines, to try the views that must stay smooth on long files. */
export const LONG_FILE = "data/schema.generated.ts";
let longText: string | undefined;
const long = () => {
  longText ??= `${Array.from({ length: 50_000 }, (_, i) =>
    i % 25 === 0
      ? `// Table ${i / 25 + 1}`
      : `export const column_${i} = { index: ${i}, nullable: ${i % 3 === 0} };`,
  ).join("\n")}\n`;
  return longText;
};

const base: [string, MockFile][] = [
  code(
    "README.md",
    "# Harbor API\n\nThe service behind the dashboard.\n\n## Limits\n\nEach client has a token bucket. See `src/middleware/rate_limit.rs`.\n",
  ),
  code(
    "Cargo.toml",
    '[package]\nname = "harbor-api"\nversion = "4.2.0"\nedition = "2024"\n\n[dependencies]\ntokio = { version = "1", features = ["full"] }\n',
  ),
  code(".gitattributes", "*.sh text eol=lf\n*.png binary\n*.bin filter=lfs diff=lfs merge=lfs -text\n"),
  code(".gitignore", "/target/\n*.log\n"),
  code(
    "src/main.rs",
    'mod config;\nmod middleware;\nmod routes;\n\n#[tokio::main]\nasync fn main() {\n    let limits = config::Limits::default();\n    println!("listening with {limits:?}");\n}\n',
  ),
  code(
    "src/config.rs",
    "#[derive(Debug, Clone)]\npub struct Limits {\n    pub per_second: f64,\n    pub burst: f64,\n}\n\nimpl Default for Limits {\n    fn default() -> Self {\n        Self { per_second: 5.0, burst: 20.0 }\n    }\n}\n",
  ),
  code("src/middleware/mod.rs", "pub mod rate_limit;\n\npub use rate_limit::RateLimiter;\n"),
  code("src/middleware/rate_limit.rs", rateLimit),
  code(
    "src/routes/session.rs",
    'pub fn open_session(user: &str) -> String {\n    // TODO: expire sessions after a day\n    format!("session-{user}")\n}\n',
  ),
  code(
    "src/legacy/throttle.rs",
    "// The old limiter, replaced by the token bucket.\npub fn throttle(count: u32) -> bool {\n    count < 100\n}\n",
  ),
  code("docs/guide.md", "# Guide\n\nRun `cargo run`, then open http://localhost:8080.\n"),
  ["assets/logo.svg", { kind: "file", text: logo, mime: "image/svg+xml" }],
  ["assets/icon.png", { kind: "file", text: null, size: 4_812, mime: "image/png" }],
  ["assets/fonts/inter.woff2", { kind: "file", text: null, size: 98_204, mime: "application/octet-stream" }],
  ["data/events.sql", { kind: "file", text: "-- events\n", size: 12_400_000 }],
  [LONG_FILE, { kind: "file", text: "", size: 3_100_000 }],
  [
    "models/weights.bin",
    {
      kind: "file",
      text: "version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 734003200\n",
      lfs: true,
    },
  ],
  ["scripts/deploy.sh", { kind: "executable", text: '#!/bin/sh\nset -eu\necho "Deploying $1"\n' }],
  ["latest", { kind: "symlink", text: "docs/guide.md" }],
  ["vendor/charts", { kind: "submodule", text: null }],
  code("fixtures/accès refusé.json", '{\n  "status": 403,\n  "message": "accès refusé"\n}\n'),
  code("fixtures/two\nlines.txt", "A file whose name holds a line break.\n"),
  code("fixtures/caf\0e9.txt", "A file whose name is not valid UTF-8.\n"),
];

/** A commit of the fake history from a revision: ids, ref names, HEAD, `~n` and `^`. */
export function mockCommit(repoId: RepoId, revision: string): Commit {
  const { commits, branches, stashes } = mockRepo(repoId);
  const match = /^(.*?)(?:~(\d+)|(\^))?$/.exec(revision.trim());
  const [, name = "", steps, caret] = match ?? [];
  const stash = stashes.find((item) => item.oid === name);
  let commit =
    commits.find((item) => item.oid === name) ??
    (name === "HEAD"
      ? (commits.find((item) => item.refs.some((ref) => ref.isHead)) ?? commits[0])
      : commits.find((item) => item.refs.some((ref) => ref.name === name || ref.fullName === name)));
  const branch = branches.find((item) => item.name === name || item.fullName === name);
  if (!commit && branch) commit = commits.find((item) => item.oid === branch.sha);
  if (!commit && stash) commit = commits.find((item) => item.oid === stash.base);
  if (!commit && /^[0-9a-f]{4,}$/i.test(name)) commit = commits.find((item) => item.oid.startsWith(name));
  for (let i = Number(steps ?? (caret ? 1 : 0)); commit && i > 0; i--) {
    const parent: string | undefined = commit.parents[0];
    commit = commits.find((item) => item.oid === parent);
  }
  if (!commit)
    throw mockError("revisionNotFound", `fatal: ambiguous argument '${revision}': unknown revision`);
  return commit;
}

/** The files of a revision. Older versions have fewer of them. */
export function mockFiles(repoId: RepoId, revision: string): Map<string, MockFile> {
  const commit = mockCommit(repoId, revision);
  const head = mockCommit(repoId, "HEAD");
  const { commits, status } = mockRepo(repoId);
  const age = commits.indexOf(commit) - commits.indexOf(head);
  const files = new Map(base);
  // What the status calls modified or deleted exists in the last commit, what it calls new does not.
  for (const entry of status) {
    const isNew = entry.worktree === "untracked" || entry.index === "added";
    if (isNew) files.delete(entry.path);
    else if (!files.has(entry.path)) {
      files.set(entry.origPath ?? entry.path, { kind: "file", text: `// ${entry.path}\n` });
    }
  }
  if (age > 20) files.delete("src/middleware/rate_limit.rs");
  return files;
}

export function fileText(path: string, file: MockFile): string | null {
  return path === LONG_FILE ? long() : file.text;
}
