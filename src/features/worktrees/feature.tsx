import {
  Copy,
  ExternalLink,
  FolderInput,
  FolderPlus,
  FolderSearch,
  Layers,
  Lock,
  LockOpen,
  Trash2,
} from "lucide-react";
import { lazy } from "react";
import type { Worktree } from "@/bindings/Worktree";
import { defineFeature } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { openFolder } from "@/extensions/openFolder";
import type { RepoId } from "@/ipc/types";
import { openAdd, openLock, openMove, openRepair, prune, remove, unlock } from "./actions";

declare module "@/extensions/types" {
  interface Targets {
    worktree: { repoId: RepoId; worktree: Worktree };
  }
}

const isThere = (worktree: Worktree) => worktree.prunableReason === null;
const canChange = (worktree: Worktree) => !worktree.isMain && isThere(worktree);

/** Several branches checked out at once, each in its own folder. */
export default defineFeature({
  id: "worktrees",
  views: [
    {
      id: "worktrees",
      list: lazy(() => import("./WorktreeList")),
      detail: lazy(() => import("./WorktreeDetail")),
    },
  ],
  commands: [
    {
      id: "worktree.add",
      scope: "repo",
      title: "worktrees:add.command",
      keywords: ["worktree", "folder", "dossier"],
      icon: FolderPlus,
      run: ({ repo }) => openAdd(repo.id),
    },
    {
      id: "worktree.prune",
      scope: "repo",
      title: "worktrees:prune.command",
      keywords: ["worktree", "prune"],
      icon: Layers,
      run: ({ repo }) => prune(repo.id),
    },
    {
      id: "worktree.repair",
      scope: "repo",
      title: "worktrees:repair.command",
      keywords: ["worktree", "repair"],
      icon: FolderSearch,
      run: ({ repo }) => openRepair(repo.id),
    },
  ],
  menus: {
    worktree: [
      {
        id: "worktree.open",
        group: "open",
        title: "worktrees:open",
        icon: ExternalLink,
        when: ({ worktree }) => isThere(worktree) && !worktree.isCurrent,
        run: ({ worktree }) => openFolder(worktree.path),
      },
      {
        id: "worktree.move",
        group: "edit",
        order: 1,
        title: "worktrees:move.open",
        icon: FolderInput,
        when: ({ worktree }) => canChange(worktree),
        run: ({ repoId, worktree }) => openMove(repoId, worktree),
      },
      {
        id: "worktree.lock",
        group: "edit",
        order: 2,
        title: "worktrees:lock.open",
        icon: Lock,
        when: ({ worktree }) => canChange(worktree) && worktree.lockReason === null,
        run: ({ repoId, worktree }) => openLock(repoId, worktree),
      },
      {
        id: "worktree.unlock",
        group: "edit",
        order: 3,
        title: "worktrees:lock.unlock",
        icon: LockOpen,
        when: ({ worktree }) => canChange(worktree) && worktree.lockReason !== null,
        run: ({ repoId, worktree }) => unlock(repoId, worktree),
      },
      {
        id: "worktree.copy",
        group: "copy",
        title: "worktrees:copyPath",
        icon: Copy,
        run: ({ worktree }) => copyText(worktree.path),
      },
      {
        id: "worktree.remove",
        group: "danger",
        title: "worktrees:remove.open",
        icon: Trash2,
        shortcut: "delete",
        when: ({ worktree }) => canChange(worktree) && !worktree.isCurrent,
        run: ({ repoId, worktree }) => remove(repoId, worktree),
      },
      {
        id: "worktree.forget",
        group: "danger",
        title: "worktrees:prune.forget",
        icon: Trash2,
        when: ({ worktree }) => !isThere(worktree),
        run: ({ repoId }) => prune(repoId),
      },
    ],
    branch: [
      {
        id: "worktree.fromBranch",
        group: "open",
        order: 60,
        title: "worktrees:fromBranch",
        icon: FolderPlus,
        when: ({ branch }) => branch.worktree === null,
        run: ({ repoId, branch }) =>
          openAdd(
            repoId,
            branch.remote === null
              ? { what: "branch", start: branch.fullName }
              : { what: "new", start: branch.fullName, name: branch.shortName },
          ),
      },
      {
        id: "worktree.ofBranch",
        group: "open",
        order: 60,
        title: "worktrees:ofBranch",
        icon: Layers,
        when: ({ branch }) => branch.worktree !== null && !branch.current,
        run: ({ branch }) => branch.worktree !== null && openFolder(branch.worktree),
      },
    ],
    commit: [
      {
        id: "worktree.fromCommit",
        group: "open",
        order: 60,
        title: "worktrees:fromCommit",
        icon: FolderPlus,
        when: ({ commits }) => commits.length === 1,
        run: ({ repoId, commits: [commit] }) =>
          commit && openAdd(repoId, { what: "detached", start: commit.sha }),
      },
    ],
  },
});
