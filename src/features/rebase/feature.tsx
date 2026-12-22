import { ListTree } from "lucide-react";
import { lazy } from "react";
import { type CommitTarget, defineFeature, navigate, reportError } from "@/extensions";
import { getRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { loadPlan, targetFrom, useDrafts } from "@/sequencer/draft";
import { rebaseView } from "@/sequencer/run";

const isFree = (repoId: RepoId) => {
  const repo = getRepository(repoId);
  return repo !== null && repo.operation === null && repo.conflicts === 0;
};

/** The plan of all the commits from this one to the tip of the branch. */
async function planFrom(repoId: RepoId, commit: CommitTarget): Promise<void> {
  try {
    useDrafts.getState().open(repoId, await loadPlan(repoId, targetFrom(commit.parents)));
    navigate(rebaseView, {}, repoId);
  } catch (error) {
    reportError(error, repoId);
  }
}

/** Rewriting a series of commits: the list of steps, what it makes, and a rebase that waits. */
export default defineFeature({
  id: "rebase",
  views: [
    {
      id: rebaseView,
      title: "rebase:title",
      description: "rebase:description",
      icon: ListTree,
      nav: "tools",
      order: 45,
      component: lazy(() => import("./RebaseView")),
    },
  ],
  commands: [
    {
      id: "rebase.plan",
      scope: "repo",
      title: "rebase:command.open",
      keywords: ["rebase", "interactive", "squash", "reorder", "clean", "réorganiser", "nettoyer", "ranger"],
      icon: ListTree,
      run: ({ repo }) => navigate(rebaseView, {}, repo.id),
    },
  ],
  menus: {
    commit: [
      {
        id: "rebase.from",
        group: "edit",
        order: 90,
        title: "rebase:menu.from",
        icon: ListTree,
        when: ({ repoId }) => isFree(repoId),
        run: ({ repoId, commits }) => {
          const oldest = commits.at(-1);
          return oldest && planFrom(repoId, oldest);
        },
      },
    ],
    branch: [
      {
        id: "rebase.onto",
        group: "git",
        // Next to the simple rebase of the merge feature.
        order: 2,
        title: "rebase:menu.onto",
        icon: ListTree,
        when: ({ repoId, branch }) => !branch.current && isFree(repoId),
        run: ({ repoId, branch }) => {
          useDrafts.getState().close(repoId);
          navigate(rebaseView, { onto: branch.fullName }, repoId);
        },
      },
    ],
  },
});
