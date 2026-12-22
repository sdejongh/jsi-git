import {
  Archive,
  ArchiveRestore,
  ArchiveX,
  Copy,
  GitBranchPlus,
  PencilLine,
  Trash2,
  Undo2,
} from "lucide-react";
import { lazy } from "react";
import { defineFeature } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { listStashes } from "@/ipc/branch";
import { apply, clear, drop, openBranch, openCreate, openRename } from "./actions";
import { titleOf } from "./model";

/** Changes put aside, to come back to them later. */
export default defineFeature({
  id: "stash",
  views: [
    {
      id: "stashes",
      list: lazy(() => import("./StashList")),
      detail: lazy(() => import("./StashDetail")),
    },
  ],
  commands: [
    {
      id: "stash.create",
      scope: "repo",
      title: "stash:create.command",
      toolbarTitle: "stash:create.toolbar",
      keywords: ["stash", "remiser", "shelve"],
      icon: Archive,
      shortcut: "mod+shift+h",
      toolbar: 30,
      when: ({ repo }) => repo.headSha !== null,
      run: ({ repo }) => openCreate(repo.id),
    },
    {
      id: "stash.pop",
      scope: "repo",
      title: "stash:menu.popLast",
      keywords: ["stash", "pop"],
      icon: ArchiveRestore,
      run: async ({ repo }) => {
        const [last] = await listStashes(repo.id);
        if (last) await apply(repo.id, last, { drop: true });
      },
    },
    {
      id: "stash.clear",
      scope: "repo",
      title: "stash:clear.open",
      keywords: ["stash"],
      icon: ArchiveX,
      run: ({ repo }) => clear(repo.id),
    },
  ],
  shortcutNotes: [
    { id: "stash.apply", binding: "enter", title: "stash:shortcut.apply" },
    { id: "stash.delete", binding: "delete", title: "stash:shortcut.drop" },
  ],
  menus: {
    stash: [
      {
        id: "stash.apply",
        group: "git",
        order: 1,
        title: "stash:menu.apply",
        icon: ArchiveRestore,
        run: ({ repoId, stash }) => apply(repoId, stash),
      },
      {
        id: "stash.popOne",
        group: "git",
        order: 2,
        title: "stash:menu.pop",
        icon: Undo2,
        run: ({ repoId, stash }) => apply(repoId, stash, { drop: true }),
      },
      {
        id: "stash.branch",
        group: "git",
        order: 3,
        title: "stash:menu.branch",
        icon: GitBranchPlus,
        run: ({ repoId, stash }) => openBranch(repoId, stash),
      },
      {
        id: "stash.rename",
        group: "edit",
        title: "stash:menu.rename",
        icon: PencilLine,
        run: ({ repoId, stash }) => openRename(repoId, stash),
      },
      {
        id: "stash.copy",
        group: "copy",
        title: "stash:menu.copy",
        icon: Copy,
        run: ({ stash }) => copyText(titleOf(stash).text),
      },
      {
        id: "stash.drop",
        group: "danger",
        title: "stash:menu.drop",
        icon: Trash2,
        shortcut: "delete",
        run: ({ repoId, stash }) => drop(repoId, stash),
      },
    ],
    file: [
      {
        id: "stash.files",
        group: "git",
        order: 60,
        title: ({ files }) => ({ key: "stash:menu.files", values: { count: files.length } }),
        icon: Archive,
        when: ({ area }) => area === "staged" || area === "unstaged",
        run: ({ repoId, files }) =>
          openCreate(
            repoId,
            files.map((file) => file.path),
          ),
      },
    ],
  },
});
