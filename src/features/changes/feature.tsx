import {
  Copy,
  EyeOff,
  FilePen,
  FilePlus2,
  Files,
  FolderOpen,
  HelpCircle,
  ListFilter,
  Minus,
  PencilLine,
  Plus,
  SquarePen,
  Trash2,
  Undo2,
  Unlink,
} from "lucide-react";
import { lazy } from "react";
import { openDialog } from "@/components";
import { defineFeature, navigate, type RepoContext, type Targets } from "@/extensions";
import { openInEditor, revealFile } from "@/ipc/file";
import {
  copyPaths,
  discardAll,
  fromTarget,
  hideChanges,
  intentToAdd,
  moveRows,
  openIgnore,
  openRename,
  removeTracked,
  selectedRows,
  shownRows,
} from "./actions";
import { ChangesBadge } from "./ChangesBadge";
import { ChooseFile } from "./ChooseFile";
import { type ChangeRow, movable } from "./entries";
import { changesPreferences, useChangesStore, viewId } from "./store";
import { WhyIgnoredDialog } from "./WhyIgnoredDialog";

type FileTarget = Targets["file"];
type Move = "stage" | "unstage" | "discard";

const only = (target: FileTarget) => (target.files.length === 1 ? fromTarget(target)[0] : undefined);
const canMove = (move: Move) => (target: FileTarget) => movable(fromTarget(target), move).length > 0;
const exists = (row: ChangeRow | undefined) => row !== undefined && row.kind !== "deleted";
/** Known to git, whole on disk, and not in the middle of a merge. */
const isTracked = (row: ChangeRow | undefined) =>
  exists(row) && row?.area !== "untracked" && row?.area !== "conflicted";
const areNew = (target: FileTarget) =>
  target.area === "unstaged" && target.files.every((file) => file.kind === null);

const showFilter = ({ repo }: RepoContext) => {
  const { filters, setFilter } = useChangesStore.getState();
  if (filters[repo.id] == null) setFilter(repo.id, "");
  else document.getElementById("changes-filter")?.focus();
};

/** Choosing what goes in the next commit. The form itself comes from the commit feature, through a slot. */
export default defineFeature({
  id: "changes",
  views: [
    {
      id: viewId,
      badge: ChangesBadge,
      list: lazy(() => import("./ChangesList")),
      detail: lazy(() => import("./FileDiff")),
      emptyDetail: ChooseFile,
    },
  ],
  commands: [
    {
      id: "changes.stageAll",
      scope: "repo",
      title: "changes:command.stageAll",
      keywords: ["add", "index"],
      icon: Plus,
      shortcut: "mod+shift+a",
      view: viewId,
      when: ({ repo }) => movable(shownRows.get(repo.id) ?? [], "stage").length > 0,
      run: ({ repo }) => moveRows(repo.id, "stage", shownRows.get(repo.id) ?? []),
    },
    {
      id: "changes.unstageAll",
      scope: "repo",
      title: "changes:command.unstageAll",
      keywords: ["reset", "index"],
      icon: Minus,
      shortcut: "mod+shift+u",
      view: viewId,
      when: ({ repo }) => movable(shownRows.get(repo.id) ?? [], "unstage").length > 0,
      run: ({ repo }) => moveRows(repo.id, "unstage", shownRows.get(repo.id) ?? []),
    },
    {
      id: "changes.discardAll",
      scope: "repo",
      title: "changes:menu.discardAll",
      keywords: ["restore", "clean", "checkout"],
      icon: Undo2,
      danger: true,
      when: ({ repo }) => repo.changes > 0,
      run: ({ repo }) => {
        navigate(viewId, {}, repo.id);
        return discardAll(repo.id);
      },
    },
    {
      id: "changes.filter",
      scope: "repo",
      title: "changes:filter",
      icon: ListFilter,
      shortcut: "mod+f",
      view: viewId,
      when: ({ repo, viewId: current }) => current === viewId && repo.changes > 0,
      run: showFilter,
    },
    {
      id: "changes.rename",
      scope: "repo",
      title: "changes:rename.title",
      icon: PencilLine,
      shortcut: "f2",
      view: viewId,
      when: ({ repo, viewId: current }) =>
        current === viewId && selectedRows(repo.id).length === 1 && isTracked(selectedRows(repo.id)[0]),
      run: ({ repo }) => {
        const [row] = selectedRows(repo.id);
        if (row) return openRename(repo.id, row);
      },
    },
    {
      id: "changes.layout",
      scope: "repo",
      title: "changes:command.layout",
      icon: Files,
      view: viewId,
      when: (ctx) => ctx.viewId === viewId,
      run: () => {
        const { layout } = changesPreferences.get();
        changesPreferences.set({ layout: layout === "list" ? "tree" : "list" });
      },
    },
    {
      id: "changes.whyIgnored",
      scope: "repo",
      title: "changes:why.command",
      keywords: ["gitignore", "check-ignore"],
      icon: HelpCircle,
      run: ({ repo }) => openDialog(<WhyIgnoredDialog repoId={repo.id} />),
    },
  ],
  shortcutNotes: [
    { id: "changes.move", binding: "space", title: "changes:shortcut.move" },
    { id: "changes.discard", binding: "delete", title: "changes:shortcut.discard" },
    { id: "changes.open", binding: "enter", title: "changes:shortcut.open" },
    { id: "diff.nextBlock", binding: "n", title: "diff:shortcuts.nextBlock" },
    { id: "diff.previousBlock", binding: "p", title: "diff:shortcuts.previousBlock" },
    { id: "diff.select", binding: "space", title: "diff:shortcuts.select" },
    { id: "diff.stage", binding: "enter", title: "diff:shortcuts.stage" },
    { id: "diff.discard", binding: "delete", title: "diff:shortcuts.discard" },
    { id: "diff.reveal", binding: "e", title: "diff:shortcuts.reveal" },
  ],
  menus: {
    file: [
      {
        id: "changes.openEditor",
        group: "open",
        order: 1,
        title: "changes:menu.editor",
        icon: SquarePen,
        shortcut: "enter",
        when: (target) => exists(only(target)),
        run: ({ repoId, files }) => openInEditor(repoId, files[0]?.path ?? null),
      },
      {
        id: "changes.reveal",
        group: "open",
        order: 2,
        title: "changes:menu.reveal",
        icon: FolderOpen,
        when: (target) => exists(only(target)),
        run: ({ repoId, files }) => revealFile(repoId, files[0]?.path ?? ""),
      },
      {
        id: "changes.stage",
        group: "edit",
        order: 1,
        title: ({ files }) => ({ key: "changes:menu.stage", values: { count: files.length } }),
        icon: Plus,
        shortcut: "space",
        when: canMove("stage"),
        run: (target) => moveRows(target.repoId, "stage", fromTarget(target)),
      },
      {
        id: "changes.unstage",
        group: "edit",
        order: 2,
        title: ({ files }) => ({ key: "changes:menu.unstage", values: { count: files.length } }),
        icon: Minus,
        shortcut: "space",
        when: canMove("unstage"),
        run: (target) => moveRows(target.repoId, "unstage", fromTarget(target)),
      },
      {
        id: "changes.intentToAdd",
        group: "edit",
        order: 3,
        title: "changes:menu.intentToAdd",
        icon: FilePlus2,
        when: (target) => areNew(target) && target.files.every((file) => !file.path.endsWith("/")),
        run: (target) => intentToAdd(target.repoId, fromTarget(target)),
      },
      {
        id: "changes.rename",
        group: "edit",
        order: 4,
        title: "changes:menu.rename",
        icon: FilePen,
        shortcut: "f2",
        when: (target) => isTracked(only(target)),
        run: (target) => {
          const row = only(target);
          if (row) return openRename(target.repoId, row);
        },
      },
      {
        id: "changes.ignore",
        group: "git",
        order: 1,
        title: "changes:menu.ignore",
        icon: EyeOff,
        when: (target) => target.area !== "conflicted" && exists(only(target)),
        run: (target) => {
          const row = only(target);
          if (row) return openIgnore(target.repoId, row);
        },
      },
      {
        id: "changes.hide",
        group: "git",
        order: 2,
        title: "changes:menu.hide",
        icon: EyeOff,
        when: (target) => target.area === "unstaged" && !target.files.some((file) => file.kind === null),
        run: (target) => hideChanges(target.repoId, fromTarget(target)),
      },
      {
        id: "changes.untrack",
        group: "git",
        order: 3,
        title: "changes:menu.untrack",
        icon: Unlink,
        when: (target) => fromTarget(target).length > 0 && fromTarget(target).every(isTracked),
        run: (target) => removeTracked(target.repoId, fromTarget(target), true),
      },
      {
        id: "changes.copyPath",
        group: "copy",
        order: 1,
        title: ({ files }) => ({ key: "changes:menu.copyPath", values: { count: files.length } }),
        icon: Copy,
        run: ({ files }) => copyPaths(files.map((file) => file.path)),
      },
      {
        id: "changes.discard",
        group: "danger",
        order: 1,
        title: (target) => ({
          key: areNew(target) ? "changes:menu.delete" : "changes:menu.discard",
          values: { count: target.files.length },
        }),
        icon: Undo2,
        shortcut: "delete",
        when: canMove("discard"),
        run: (target) => moveRows(target.repoId, "discard", fromTarget(target)),
      },
      {
        id: "changes.delete",
        group: "danger",
        order: 2,
        title: ({ files }) => ({ key: "changes:menu.delete", values: { count: files.length } }),
        icon: Trash2,
        when: (target) => fromTarget(target).length > 0 && fromTarget(target).every(isTracked),
        run: (target) => removeTracked(target.repoId, fromTarget(target), false),
      },
    ],
  },
});
