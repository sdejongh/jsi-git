import { Cherry, GitBranch, SlidersHorizontal, Undo2 } from "lucide-react";
import { defineDropAction, defineFeature } from "@/extensions";
import { applyOrAsk, askThenApply, isFree } from "./actions";

/** Copying commits to a branch, and undoing old ones with a new commit. */
export default defineFeature({
  id: "pick",
  menus: {
    commit: [
      {
        id: "pick.here",
        group: "git",
        order: 60,
        title: ({ commits }) => ({ key: "pick:menu.pick", values: { count: commits.length } }),
        icon: Cherry,
        when: ({ repoId, commits }, { repo }) => isFree(repoId) && commits[0]?.sha !== repo?.headSha,
        run: ({ repoId, commits }) => applyOrAsk(repoId, "pick", commits),
      },
      {
        id: "pick.options",
        group: "git",
        order: 61,
        title: "pick:menu.pickOptions",
        icon: GitBranch,
        when: ({ repoId }) => isFree(repoId),
        run: ({ repoId, commits }) => askThenApply(repoId, "pick", commits),
      },
      {
        id: "pick.revert",
        group: "git",
        order: 70,
        title: ({ commits }) => ({ key: "pick:menu.revert", values: { count: commits.length } }),
        icon: Undo2,
        when: ({ repoId }) => isFree(repoId),
        run: ({ repoId, commits }) => applyOrAsk(repoId, "revert", commits),
      },
      {
        id: "pick.revertOptions",
        group: "git",
        order: 71,
        title: "pick:menu.revertOptions",
        icon: SlidersHorizontal,
        when: ({ repoId }, { mode }) => mode !== "guided" && isFree(repoId),
        run: ({ repoId, commits }) => askThenApply(repoId, "revert", commits),
      },
    ],
  },
  dropActions: [
    defineDropAction({
      id: "pick.drop",
      source: "commit",
      target: "branch",
      title: "pick:menu.drop",
      values: ({ commits }, { branch }) => ({ count: commits.length, branch: branch.shortName }),
      icon: Cherry,
      when: ({ repoId }, { branch }) => branch.remote === null && isFree(repoId),
      run: ({ repoId, commits }, { branch }) => applyOrAsk(repoId, "pick", commits, branch),
    }),
    defineDropAction({
      id: "pick.dropOptions",
      source: "commit",
      target: "branch",
      title: "pick:menu.pickOptions",
      icon: SlidersHorizontal,
      when: ({ repoId }, { branch }) => branch.remote === null && isFree(repoId),
      run: ({ repoId, commits }, { branch }) => askThenApply(repoId, "pick", commits, branch),
    }),
  ],
});
