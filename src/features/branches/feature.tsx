import {
  ArrowRight,
  Cloud,
  Copy,
  FastForward,
  GitBranchPlus,
  GitCompareArrows,
  GitMerge,
  Link2,
  LogIn,
  Pencil,
  Trash2,
} from "lucide-react";
import { lazy } from "react";
import { defineFeature, switchTo } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import {
  deleteBranches,
  deleteEverywhere,
  deleteOnRemote,
  deleteSelection,
  fastForward,
  goTo,
  openCompare,
  openCreate,
  openDeleteMerged,
  openRename,
  openUpstream,
  readBranches,
} from "./actions";
import { canFastForward, keptBecause } from "./model";

/** Lists branches and changes them. Merging, rebasing and pushing come from other features. */
export default defineFeature({
  id: "branches",
  views: [
    {
      id: "branches",
      list: lazy(() => import("./BranchList")),
      detail: lazy(() => import("./BranchDetail")),
    },
  ],
  commands: [
    {
      id: "branch.create",
      scope: "repo",
      title: "branches:create.command",
      toolbarTitle: "branches:create.toolbar",
      keywords: ["branch", "branche", "checkout", "switch"],
      icon: GitBranchPlus,
      shortcut: "mod+shift+b",
      toolbar: 10,
      when: ({ repo }) => repo.headSha !== null,
      run: ({ repo }) => openCreate(repo.id),
    },
    {
      id: "branch.compare",
      scope: "repo",
      title: "branches:compare.title",
      keywords: ["diff", "différence"],
      icon: GitCompareArrows,
      run: ({ repo }) => openCompare(repo.id),
    },
    {
      id: "branch.deleteMerged",
      scope: "repo",
      title: "branches:merged.title",
      keywords: ["clean", "nettoyer", "prune"],
      icon: GitMerge,
      run: ({ repo }) => openDeleteMerged(repo.id),
    },
    {
      id: "branch.fastForwardAll",
      scope: "repo",
      title: "branches:forward.all",
      keywords: ["update", "mettre à jour"],
      icon: FastForward,
      run: async ({ repo }) => fastForward(repo.id, await readBranches(repo.id)),
    },
    {
      id: "branch.rename",
      scope: "repo",
      title: "branches:menu.renameCurrent",
      icon: Pencil,
      when: ({ repo }) => repo.branch !== null,
      run: async ({ repo }) => {
        const branch = (await readBranches(repo.id)).find((item) => item.current);
        if (branch) await openRename(repo.id, branch);
      },
    },
  ],
  shortcutNotes: [
    { id: "branches.switch", binding: "enter", title: "branches:shortcut.switch" },
    { id: "branches.delete", binding: "delete", title: "branches:shortcut.delete" },
  ],
  slots: {
    "history.commit": [
      { id: "branches.create", order: 10, component: lazy(() => import("./CreateAtCommit")) },
    ],
  },
  menus: {
    branch: [
      {
        id: "branches.switch",
        group: "open",
        order: 1,
        title: ({ branch }) => ({ key: "branches:menu.switch", values: { name: branch.shortName } }),
        icon: ArrowRight,
        when: ({ branch }) => !branch.current && branch.worktree === null,
        run: ({ repoId, branch }) => goTo(repoId, branch),
      },
      {
        id: "branches.compare",
        group: "open",
        order: 2,
        title: "branches:menu.compare",
        icon: GitCompareArrows,
        run: ({ repoId, branch }) => openCompare(repoId, undefined, branch.name),
      },
      {
        id: "branches.create",
        group: "edit",
        order: 1,
        title: "branches:menu.createFrom",
        icon: GitBranchPlus,
        run: ({ repoId, branch }) => openCreate(repoId, branch.fullName),
      },
      {
        id: "branches.rename",
        group: "edit",
        order: 2,
        title: "branches:menu.rename",
        icon: Pencil,
        when: ({ branch }) => branch.remote === null,
        run: ({ repoId, branch }) => openRename(repoId, branch),
      },
      {
        id: "branches.upstream",
        group: "edit",
        order: 3,
        title: "branches:menu.upstream",
        icon: Link2,
        when: ({ branch }) => branch.remote === null,
        run: ({ repoId, branch }) => openUpstream(repoId, branch),
      },
      {
        id: "branches.forward",
        group: "git",
        order: 30,
        title: ({ branch }) => ({ key: "branches:menu.forward", values: { upstream: branch.upstream } }),
        icon: FastForward,
        when: ({ branch }) => canFastForward(branch),
        run: ({ repoId, branch }) => fastForward(repoId, [branch]),
      },
      {
        id: "branches.copy",
        group: "copy",
        title: "branches:menu.copyName",
        icon: Copy,
        run: ({ branch }) => copyText(branch.name),
      },
      {
        id: "branches.delete",
        group: "danger",
        order: 1,
        title: "branches:menu.delete",
        icon: Trash2,
        shortcut: "delete",
        when: ({ branch }) => branch.remote === null && keptBecause(branch) === null,
        run: ({ repoId, branch }) => deleteBranches(repoId, [branch]),
      },
      {
        id: "branches.deleteEverywhere",
        group: "danger",
        order: 2,
        title: ({ branch }) => ({
          key: "branches:menu.deleteEverywhere",
          values: { upstream: branch.upstream },
        }),
        icon: Cloud,
        when: ({ branch }) =>
          branch.remote === null &&
          keptBecause(branch) === null &&
          branch.upstream !== null &&
          !branch.upstreamGone,
        run: ({ repoId, branch }) => deleteEverywhere(repoId, branch),
      },
      {
        id: "branches.deleteRemote",
        group: "danger",
        order: 3,
        title: ({ branch }) => ({ key: "branches:menu.deleteRemote", values: { remote: branch.remote } }),
        icon: Trash2,
        when: ({ branch }) => branch.remote !== null,
        run: ({ repoId, branch }) => deleteOnRemote(repoId, [branch]),
      },
    ],
    branches: [
      {
        id: "branches.compareTwo",
        group: "open",
        title: "branches:compare.title",
        icon: GitCompareArrows,
        when: ({ branches }) => branches.length === 2,
        run: ({ repoId, branches: [left, right] }) => openCompare(repoId, left?.name, right?.name),
      },
      {
        id: "branches.forwardAll",
        group: "git",
        order: 30,
        title: "branches:menu.forwardAll",
        icon: FastForward,
        when: ({ branches }) => branches.some(canFastForward),
        run: ({ repoId, branches }) => fastForward(repoId, branches),
      },
      {
        id: "branches.copyAll",
        group: "copy",
        title: "branches:menu.copyNames",
        icon: Copy,
        run: ({ branches }) => copyText(branches.map((branch) => branch.name).join("\n")),
      },
      {
        id: "branches.deleteAll",
        group: "danger",
        title: ({ branches }) => ({
          key: "branches:delete.confirm",
          values: { count: branches.length },
        }),
        icon: Trash2,
        run: ({ repoId, branches }) => deleteSelection(repoId, branches),
      },
    ],
    commit: [
      {
        id: "branches.createAt",
        group: "edit",
        order: 1,
        title: "branches:menu.createAt",
        icon: GitBranchPlus,
        when: ({ commits }) => commits.length === 1,
        run: ({ repoId, commits: [commit] }) => openCreate(repoId, commit?.sha),
      },
      {
        id: "branches.checkout",
        group: "open",
        order: 50,
        title: "branches:menu.checkout",
        icon: LogIn,
        when: ({ commits }) => commits.length === 1,
        run: ({ repoId, commits: [commit] }) =>
          commit && switchTo(repoId, { type: "detached", revision: commit.sha }, commit.sha.slice(0, 8)),
      },
    ],
    tag: [
      {
        id: "branches.createAtTag",
        group: "edit",
        order: 10,
        title: "branches:menu.createFrom",
        icon: GitBranchPlus,
        run: ({ repoId, tag }) => openCreate(repoId, tag.fullName),
      },
      {
        id: "branches.checkoutTag",
        group: "open",
        order: 50,
        title: "branches:menu.checkout",
        icon: LogIn,
        run: ({ repoId, tag }) => switchTo(repoId, { type: "detached", revision: tag.fullName }, tag.name),
      },
    ],
  },
});
