/**
 * Provisional IPC types. They describe what the shell needs until ts-rs generates src/bindings/ from Rust.
 * When a generated type exists, re-export it here under the same name, then replace the imports.
 */

export type RepoId = string;

/** Parts of a repository that the watcher reports as changed. */
export type Scope = "status" | "refs" | "config" | "stash" | "operation";

export type OperationKind = "merge" | "rebase" | "cherryPick" | "revert" | "bisect" | "am";

/** An operation git has started and not finished. */
export interface OperationState {
  kind: OperationKind;
  /** The branch or commit being merged, picked, or rebased onto. */
  source: string | null;
  /** The branch that receives the result. */
  target: string | null;
  /** Position in a rebase or a sequence, when there is one. */
  step: number | null;
  total: number | null;
  /** Files still in conflict. */
  conflicts: number;
}

/** What the sidebar and the header show about a repository. */
export interface RepoSummary {
  id: RepoId;
  name: string;
  path: string;
  groupId: string | null;
  /** Null when HEAD is detached. */
  branch: string | null;
  headSha: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Changed files, untracked included. */
  changes: number;
  conflicts: number;
  operation: OperationState | null;
  lastFetch: string | null;
  /** The folder is gone or no longer a repository. */
  missing: boolean;
  bare: boolean;
}

export interface RepoGroup {
  id: string;
  name: string;
}

/** Groups and repositories in the order chosen by the user. */
export interface Registry {
  groups: RepoGroup[];
  repos: RepoSummary[];
}

export interface RemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface RepoDetails {
  remotes: RemoteInfo[];
  defaultBranch: string | null;
  commitCount: number;
  objectsSize: number;
  objectFormat: "sha1" | "sha256";
  shallow: boolean;
  userName: string | null;
  userEmail: string | null;
}

export type ChangeKind =
  "added" | "modified" | "deleted" | "renamed" | "copied" | "typeChanged" | "untracked";

export interface StatusEntry {
  path: string;
  origPath: string | null;
  /** Change between HEAD and the index. */
  index: ChangeKind | null;
  /** Change between the index and the working tree. */
  worktree: ChangeKind | null;
  conflicted: boolean;
  additions: number | null;
  deletions: number | null;
}

export interface Branch {
  /** Short name: "main", or "origin/main". */
  name: string;
  fullName: string;
  /** Null for a local branch. */
  remote: string | null;
  upstream: string | null;
  upstreamGone: boolean;
  ahead: number;
  behind: number;
  current: boolean;
  sha: string;
  subject: string;
  committedAt: string;
}

export interface RefLabel {
  kind: "head" | "branch" | "remoteBranch" | "tag";
  name: string;
}

export interface Person {
  name: string;
  email: string;
}

/** A line from this row's centre to the next row's centre. */
export interface GraphEdge {
  from: number;
  to: number;
  color: number;
}

export interface CommitRow {
  sha: string;
  parents: string[];
  subject: string;
  author: Person;
  authoredAt: string;
  refs: RefLabel[];
  lane: number;
  color: number;
  edges: GraphEdge[];
}

export interface LogPage {
  rows: CommitRow[];
  /** Pass back to read the next page; null at the end. */
  cursor: string | null;
}

export interface FileChange {
  path: string;
  origPath: string | null;
  kind: ChangeKind;
  additions: number;
  deletions: number;
}

export interface CommitDetail {
  sha: string;
  parents: string[];
  subject: string;
  body: string;
  author: Person;
  authoredAt: string;
  committer: Person;
  committedAt: string;
  refs: RefLabel[];
  files: FileChange[];
}

export interface StashEntry {
  index: number;
  sha: string;
  message: string;
  createdAt: string;
}

export interface TagInfo {
  name: string;
  sha: string;
  annotated: boolean;
  createdAt: string;
}

export interface UndoEntry {
  id: string;
  /** What would be undone, such as "Reset main to a81f0c2". */
  label: string;
  createdAt: string;
}

export interface UndoState {
  undo: UndoEntry | null;
  redo: UndoEntry | null;
}

export interface AppInfo {
  version: string;
  gitVersion: string;
  platform: "linux" | "windows" | "macos";
}

export type GitErrorKind =
  | "Conflict"
  | "AuthFailed"
  | "NonFastForward"
  | "DirtyWorktree"
  | "LockHeld"
  | "HookFailed"
  | "NotARepository"
  | "Cancelled"
  | "Unknown";

/** The serialised form of git-core's GitError. */
export interface GitErrorPayload {
  kind: GitErrorKind | (string & {});
  message: string;
  command: string | null;
  exitCode: number | null;
  stderr: string | null;
}

/** Payload of `op:progress`. */
export interface OpProgress {
  opId: string;
  repoId: RepoId | null;
  /** Git's own phase name, such as "Receiving objects". */
  phase: string | null;
  /** 0 to 100, or null when the total is unknown. */
  percent: number | null;
}

/** Payload of `git:command`. */
export interface GitCommandEvent {
  id: string;
  repoId: RepoId | null;
  /** Arguments after "git", with credentials redacted. */
  args: string[];
  startedAt: string;
  durationMs: number;
  exitCode: number | null;
  stderr: string | null;
}
