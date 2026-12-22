import {
  ArrowRightLeft,
  Binary,
  FileMinus,
  FilePlus,
  FileWarning,
  FolderTree,
  Link2,
  PackageOpen,
  Shapes,
  Shield,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import type { IconType } from "@/components";
import { conflictOf, type FileConflict } from "./model/files";
import type { SideNames } from "./names";

const icons: Record<FileConflict, IconType> = {
  bothModified: FileWarning,
  bothAdded: FilePlus,
  deletedByOurs: FileMinus,
  deletedByTheirs: FileMinus,
  addedByOurs: FilePlus,
  addedByTheirs: FilePlus,
  bothDeleted: FileMinus,
  binary: Binary,
  symlink: Link2,
  submodule: PackageOpen,
  typeChanged: Shapes,
  modeChanged: Shield,
  fileAndFolder: FolderTree,
  renamedOldName: ArrowRightLeft,
  renamedByOurs: ArrowRightLeft,
  renamedByTheirs: ArrowRightLeft,
  renamedAndDeletedByOurs: ArrowRightLeft,
  renamedAndDeletedByTheirs: ArrowRightLeft,
};

export function ConflictIcon({ file }: { file: ConflictedFile }) {
  const Icon = icons[conflictOf(file)];
  return <Icon className="size-icon shrink-0 text-conflict" aria-hidden />;
}

/** Why the file is in conflict, naming the sides: "Deleted in main, changed in release/4.2". */
export function useConflictText(): (file: ConflictedFile, names: SideNames) => string {
  const { t } = useTranslation("conflicts");
  return (file, names) =>
    t(`type.${conflictOf(file)}`, { ours: names.ours.short, theirs: names.theirs.short });
}
