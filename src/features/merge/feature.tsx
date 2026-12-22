import { GitBranch, GitMerge, GitPullRequestArrow } from "lucide-react";
import { defineDropAction, defineFeature } from "@/extensions";
import type { Branch } from "@/ipc/types";
import { currentName, mergeInto, openMerge, openRebase, rebaseOnto } from "./actions";

/** A branch that can become the current one, or already is. */
const canReceive = (branch: Branch) => branch.remote === null && (branch.current || branch.worktree === null);
const names = (source: { branch: Branch }, target: { branch: Branch }) => ({
  source: source.branch.name,
  target: target.branch.name,
});

/** Merging and rebasing, from any place that shows a branch, a tag or a commit. */
export default defineFeature({
  id: "merge",
  commands: [
    {
      id: "merge.open",
      scope: "repo",
      title: "merge:command.merge",
      toolbarTitle: "merge:command.toolbar",
      keywords: ["merge", "fusion", "squash"],
      icon: GitMerge,
      shortcut: "mod+shift+m",
      toolbar: 20,
      when: ({ repo }) => repo.headSha !== null && repo.operation === null,
      run: ({ repo }) => openMerge(repo.id),
    },
    {
      id: "rebase.open",
      scope: "repo",
      title: "merge:command.rebase",
      keywords: ["rebase", "linear", "linéaire"],
      icon: GitPullRequestArrow,
      when: ({ repo }) => repo.branch !== null && repo.operation === null,
      run: ({ repo }) => openRebase(repo.id),
    },
  ],
  menus: {
    branch: [
      {
        id: "merge.branch",
        group: "git",
        order: 1,
        title: ({ repoId }) => ({ key: "merge:menu.merge", values: { into: currentName(repoId) } }),
        icon: GitMerge,
        when: ({ branch }) => !branch.current,
        run: ({ repoId, branch }) => openMerge(repoId, [branch.fullName]),
      },
      {
        id: "merge.rebaseOnto",
        group: "git",
        order: 2,
        title: ({ repoId }) => ({ key: "merge:menu.rebase", values: { name: currentName(repoId) } }),
        icon: GitPullRequestArrow,
        when: ({ branch }) => !branch.current,
        run: ({ repoId, branch }) => openRebase(repoId, branch.fullName),
      },
      {
        id: "merge.into",
        group: "git",
        order: 3,
        title: ({ branch }) => ({
          key: branch.current ? "merge:menu.mergeHere" : "merge:menu.switchAndMerge",
          values: { name: branch.name },
        }),
        icon: GitBranch,
        when: ({ branch }) => canReceive(branch),
        run: ({ repoId, branch }) => mergeInto(repoId, [], branch),
      },
      {
        id: "merge.rebaseThis",
        group: "git",
        order: 4,
        title: ({ branch }) => ({
          key: branch.current ? "merge:menu.rebaseThis" : "merge:menu.switchAndRebase",
          values: { name: branch.name },
        }),
        icon: GitPullRequestArrow,
        when: ({ branch }) => canReceive(branch),
        run: ({ repoId, branch }) => rebaseOnto(repoId, branch, ""),
      },
    ],
    branches: [
      {
        id: "merge.branches",
        group: "git",
        order: 1,
        title: ({ repoId, branches }) => ({
          key: "merge:menu.mergeAll",
          values: { count: branches.length, into: currentName(repoId) },
        }),
        icon: GitMerge,
        when: ({ branches }) => branches.every((branch) => !branch.current),
        run: ({ repoId, branches }) =>
          openMerge(
            repoId,
            branches.map((branch) => branch.fullName),
          ),
      },
    ],
    tag: [
      {
        id: "merge.tag",
        group: "git",
        order: 20,
        title: ({ repoId }) => ({ key: "merge:menu.merge", values: { into: currentName(repoId) } }),
        icon: GitMerge,
        run: ({ repoId, tag }) => openMerge(repoId, [tag.fullName]),
      },
    ],
    commit: [
      {
        id: "merge.commit",
        group: "git",
        order: 40,
        title: ({ repoId }) => ({ key: "merge:menu.mergeCommit", values: { into: currentName(repoId) } }),
        icon: GitMerge,
        when: ({ commits }) => commits.length === 1,
        run: ({ repoId, commits }) =>
          openMerge(
            repoId,
            commits.map((commit) => commit.sha),
          ),
      },
    ],
  },
  dropActions: [
    defineDropAction({
      id: "merge.drop",
      source: "branch",
      target: "branch",
      order: 1,
      modes: ["visual"],
      title: "merge:drop.merge",
      values: names,
      icon: GitMerge,
      when: ({ branch }, { branch: into }) => into.current && branch.fullName !== into.fullName,
      run: ({ repoId, branch }, { branch: into }) => mergeInto(repoId, [branch.fullName], into),
    }),
    defineDropAction({
      id: "merge.dropSwitching",
      source: "branch",
      target: "branch",
      order: 1,
      modes: ["visual"],
      title: "merge:drop.switchAndMerge",
      values: names,
      icon: GitMerge,
      when: ({ branch }, { branch: into }) =>
        !into.current && canReceive(into) && branch.fullName !== into.fullName,
      run: ({ repoId, branch }, { branch: into }) => mergeInto(repoId, [branch.fullName], into),
    }),
    defineDropAction({
      id: "merge.dropRebase",
      source: "branch",
      target: "branch",
      order: 2,
      modes: ["visual"],
      title: "merge:drop.rebase",
      values: names,
      icon: GitPullRequestArrow,
      when: ({ branch }, { branch: onto }) => branch.current && branch.fullName !== onto.fullName,
      run: ({ repoId, branch }, { branch: onto }) => rebaseOnto(repoId, branch, onto.fullName),
    }),
    defineDropAction({
      id: "merge.dropRebaseSwitching",
      source: "branch",
      target: "branch",
      order: 2,
      modes: ["visual"],
      title: "merge:drop.switchAndRebase",
      values: names,
      icon: GitPullRequestArrow,
      when: ({ branch }, { branch: onto }) =>
        !branch.current && canReceive(branch) && branch.fullName !== onto.fullName,
      run: ({ repoId, branch }, { branch: onto }) => rebaseOnto(repoId, branch, onto.fullName),
    }),
  ],
});
