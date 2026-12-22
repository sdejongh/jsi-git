import type { ArchiveOptions } from "@/bindings/ArchiveOptions";
import type { BlobContent } from "@/bindings/BlobContent";
import type { FileAttribute } from "@/bindings/FileAttribute";
import type { FileList } from "@/bindings/FileList";
import type { LastChange } from "@/bindings/LastChange";
import type { RepoPath } from "@/bindings/RepoPath";
import type { SaveOptions } from "@/bindings/SaveOptions";
import type { TreeEntry } from "@/bindings/TreeEntry";
import { call } from "./client";
import type { RepoId } from "./types";

/* A null revision is the working tree, as it is on disk. */

export const getTree = (repoId: RepoId, revision: string | null, directory: RepoPath | null) =>
  call<TreeEntry[]>("files_tree", { repoId, revision, directory });
export const readFile = (repoId: RepoId, revision: string | null, path: RepoPath, maxBytes?: number) =>
  call<BlobContent>("files_read", { repoId, revision, path, maxBytes });
/** Every file, to find one by its name. */
export const listFiles = (repoId: RepoId, revision: string | null, opId: string) =>
  call<FileList>("files_list", { repoId, revision, opId });
/** Can be long: ask once the tree is shown, and cancel with `op_cancel`. */
export const getLastChanges = (repoId: RepoId, revision: string, directory: RepoPath | null, opId: string) =>
  call<LastChange[]>("files_last_changes", { repoId, revision, directory, opId });
export const saveFile = (
  repoId: RepoId,
  revision: string,
  path: RepoPath,
  destination: string,
  options: SaveOptions,
  confirmed: boolean,
  opId: string,
) => call<void>("files_save", { repoId, revision, path, destination, options, confirmed, opId });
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
/** The save dialog of the system. Null when the user cancels. */
export const pickSaveFile = (title: string, defaultName: string) =>
  call<string | null>("app_pick_save_file", { title, defaultName });
