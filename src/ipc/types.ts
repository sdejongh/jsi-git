/**
 * The types of the backend, under one roof, and the two shapes the interface derives from them. Types
 * that only one domain uses are imported from @/bindings directly.
 */
import type { BranchTip } from "@/bindings/BranchTip";
import type { Operation } from "@/bindings/Operation";
import type { RegisteredRepo } from "@/bindings/RegisteredRepo";
import type { GitError } from "./errors";

export type { AppError } from "@/bindings/AppError";
export type { AppInfo } from "@/bindings/AppInfo";
export type { BranchList } from "@/bindings/BranchList";
export type { ChangeKind } from "@/bindings/ChangeKind";
export type { ErrorKind } from "@/bindings/ErrorKind";
export type { FileStatus } from "@/bindings/FileStatus";
export type { LoggedCommand } from "@/bindings/LoggedCommand";
export type { Operation } from "@/bindings/Operation";
export type { OperationKind } from "@/bindings/OperationKind";
export type { OpInfo } from "@/bindings/OpInfo";
export type { OpProgress } from "@/bindings/OpProgress";
export type { RegisteredRepo } from "@/bindings/RegisteredRepo";
export type { Registry } from "@/bindings/Registry";
export type { Remote } from "@/bindings/Remote";
export type { RepoGroup } from "@/bindings/RepoGroup";
export type { RepoId } from "@/bindings/RepoId";
export type { RepoInfo } from "@/bindings/RepoInfo";
export type { RepoSummary } from "@/bindings/RepoSummary";
export type { Scope } from "@/bindings/Scope";
export type { StashEntry } from "@/bindings/StashEntry";
export type { Status } from "@/bindings/Status";
export type { Tag } from "@/bindings/Tag";
export type { UndoEntry } from "@/bindings/UndoEntry";
export type { UndoHistory } from "@/bindings/UndoHistory";

/** A repository of the list with its live state: `RegisteredRepo` and `RepoSummary` in one object. */
export interface Repository extends RegisteredRepo {
  bare: boolean;
  /** Whether the state below was read. Until then it says nothing. */
  loaded: boolean;
  /** Why the state cannot be read. */
  error: GitError | null;
  /** Null when HEAD is detached. */
  branch: string | null;
  /** Null when there is no commit yet. */
  headSha: string | null;
  /** Such as "origin/main". */
  upstream: string | null;
  /** An upstream is configured, but it was deleted. */
  upstreamGone: boolean;
  ahead: number;
  behind: number;
  /** Changed files, untracked and conflicted included. */
  changes: number;
  conflicts: number;
  stashCount: number;
  /** The operation git has started and not finished. */
  operation: Operation | null;
  /** Milliseconds since the Unix epoch. */
  lastFetch: number | null;
}

/** A local or remote branch, for the places that list both: `LocalBranch` and `RemoteBranch` in one. */
export interface Branch {
  /** "main", or "origin/main". */
  name: string;
  /** Without the remote: "main" for both. */
  shortName: string;
  fullName: string;
  /** Null for a local branch. */
  remote: string | null;
  /** The default branch of its remote. */
  isDefault: boolean;
  current: boolean;
  /** Such as "origin/main". */
  upstream: string | null;
  upstreamGone: boolean;
  ahead: number;
  behind: number;
  /** The folder of the worktree where it is checked out. */
  worktree: string | null;
  sha: string;
  tip: BranchTip;
}
