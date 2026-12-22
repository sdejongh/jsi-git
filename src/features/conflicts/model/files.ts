import type { ConflictedFile } from "@/bindings/ConflictedFile";
import type { ConflictVersion } from "@/bindings/ConflictVersion";
import type { RepoPath } from "@/bindings/RepoPath";
import type { Side } from "./sides";

/** Why a file is in conflict, in the words of the interface: `conflicts:type.<type>`. */
export type FileConflict =
  | "bothModified"
  | "bothAdded"
  | "deletedByOurs"
  | "deletedByTheirs"
  | "addedByOurs"
  | "addedByTheirs"
  | "bothDeleted"
  | "binary"
  | "symlink"
  | "submodule"
  | "typeChanged"
  | "modeChanged"
  | "fileAndFolder"
  | "renamedOldName"
  | "renamedByOurs"
  | "renamedByTheirs"
  | "renamedAndDeletedByOurs"
  | "renamedAndDeletedByTheirs";

const isFile = (version: ConflictVersion) => version.kind === "file" || version.kind === "executableFile";

export function conflictOf(file: ConflictedFile): FileConflict {
  const versions = [file.base, file.ours, file.theirs].filter((version) => version !== null);
  const isFileOnBothSides = file.ours && file.theirs && isFile(file.ours) === isFile(file.theirs);
  if (versions.some((version) => version.kind === "submodule")) return "submodule";
  if (file.cause === "distinct types" || (file.ours && file.theirs && !isFileOnBothSides))
    return "typeChanged";
  if (versions.some((version) => version.kind === "symlink")) return "symlink";
  switch (file.cause) {
    case "file/directory":
      return "fileAndFolder";
    case "distinct modes":
      return "modeChanged";
    case "binary":
      if (file.ours && file.theirs) return "binary";
      break;
    case "rename/rename":
      if (file.kind === "bothDeleted") return "renamedOldName";
      if (file.kind === "addedByUs") return "renamedByOurs";
      if (file.kind === "addedByThem") return "renamedByTheirs";
      break;
    case "rename/delete":
      if (!file.ours) return "renamedAndDeletedByOurs";
      if (!file.theirs) return "renamedAndDeletedByTheirs";
      break;
  }
  const kinds = {
    bothModified: "bothModified",
    bothAdded: "bothAdded",
    bothDeleted: "bothDeleted",
    addedByUs: "addedByOurs",
    addedByThem: "addedByTheirs",
    deletedByUs: "deletedByOurs",
    deletedByThem: "deletedByTheirs",
  } as const;
  return kinds[file.kind];
}

/** What choosing a side does to a file: `conflicts:outcome.<outcome>`. */
export type SideOutcome = "keepFile" | "deleteFile" | "keepLink" | "keepCommit" | "stayDeleted";

export function outcomeOf(file: ConflictedFile, side: Side): SideOutcome {
  const version = file[side];
  if (!version) return file.ours || file.theirs ? "deleteFile" : "stayDeleted";
  if (version.kind === "submodule") return "keepCommit";
  return version.kind === "symlink" ? "keepLink" : "keepFile";
}

/** The two new names of a file that both sides renamed, with everything to settle at once. */
export interface DoubleRename {
  oldName: RepoPath | null;
  names: Record<Side, RepoPath>;
  /** All the entries still in conflict. Taking one side for all keeps its name and removes the others. */
  paths: RepoPath[];
}

export function doubleRenameOf(file: ConflictedFile, files: readonly ConflictedFile[]): DoubleRename | null {
  if (file.cause !== "rename/rename") return null;
  const group = files.filter((other) => other.path === file.path || file.related.includes(other.path));
  const ours = group.find((other) => other.ours && !other.theirs);
  const theirs = group.find((other) => other.theirs && !other.ours);
  if (!ours || !theirs) return null;
  return {
    oldName: group.find((other) => !other.ours && !other.theirs)?.path ?? null,
    names: { ours: ours.path, theirs: theirs.path },
    paths: group.map((other) => other.path),
  };
}
