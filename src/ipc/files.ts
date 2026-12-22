import type { ArchiveOptions } from "@/bindings/ArchiveOptions";
import type { BlobContent } from "@/bindings/BlobContent";
import type { DiffOptions } from "@/bindings/DiffOptions";
import type { DiffSides } from "@/bindings/DiffSides";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileAttribute } from "@/bindings/FileAttribute";
import type { FileDiff } from "@/bindings/FileDiff";
import type { LastChange } from "@/bindings/LastChange";
import type { RepoPath } from "@/bindings/RepoPath";
import type { SaveOptions } from "@/bindings/SaveOptions";
import type { Status } from "@/bindings/Status";
import type { TreeEntry } from "@/bindings/TreeEntry";
import { call } from "./client";
import type { RepoId } from "./types";

export const getTree = (repoId: RepoId, revision: string, directory: RepoPath | null) =>
  call<TreeEntry[]>("files_tree", { repoId, revision, directory });
/** Can be long: ask once the tree is shown, and cancel with `op_cancel`. */
export const getLastChanges = (repoId: RepoId, revision: string, directory: RepoPath | null, opId: string) =>
  call<LastChange[]>("files_last_changes", { repoId, revision, directory, opId });
export const readFile = (repoId: RepoId, revision: string, path: RepoPath, maxBytes?: number) =>
  call<BlobContent>("files_read", { repoId, revision, path, maxBytes });
/** `overwrite` of an existing file needs `confirmed`. */
export const saveFile = (
  repoId: RepoId,
  revision: string,
  path: RepoPath,
  destination: string,
  options: SaveOptions,
  confirmed: boolean,
  opId: string,
) => call<void>("files_save", { repoId, revision, path, destination, options, confirmed, opId });
/** Like `saveFile` for `overwrite`. */
export const archiveFiles = (
  repoId: RepoId,
  revision: string,
  destination: string,
  options: ArchiveOptions,
  confirmed: boolean,
  opId: string,
) => call<void>("files_archive", { repoId, revision, destination, options, confirmed, opId });
export const getAttributes = (repoId: RepoId, paths: RepoPath[], source: string | null) =>
  call<FileAttribute[]>("files_attributes", { repoId, paths, source });
/** Puts files back as they are in `source`, in the working tree. Can be undone. */
export const restoreFiles = (repoId: RepoId, paths: RepoPath[], source: string, opId: string) =>
  call<void>("restore_paths", { repoId, paths, options: { source, worktree: true }, opId });

/*
 * What the file views need from other domains. The working tree has no listing of its own: it is the tree
 * of HEAD corrected by the status, and its modified files are read as the new side of their difference.
 */
export const getWorktreeStatus = (repoId: RepoId) =>
  call<Status>("status_get", { repoId, options: { untracked: "all" } });
export const getSides = (repoId: RepoId, target: DiffTarget, path: RepoPath, originalPath: RepoPath | null) =>
  call<DiffSides | null>("diff_sides", { repoId, target, path, originalPath });
export const getDifference = (repoId: RepoId, target: DiffTarget, path: RepoPath, options: DiffOptions) =>
  call<FileDiff | null>("diff_file", { repoId, target, path, originalPath: null, options });
export const openFileInEditor = (repoId: RepoId, path: RepoPath) =>
  call<void>("app_open_editor", { repoId, path });
