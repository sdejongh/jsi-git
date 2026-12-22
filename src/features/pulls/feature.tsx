import { GitPullRequestCreate } from "lucide-react";
import { lazy } from "react";
import { defineFeature } from "@/extensions";
import { openCreate } from "./actions";
import { ViewName } from "./ViewName";

/** Pull requests, which GitLab calls merge requests. */
export default defineFeature({
  id: "pulls",
  views: [
    {
      id: "pulls",
      list: lazy(() => import("./PullList")),
      detail: lazy(() => import("./PullDetail")),
    },
  ],
  commands: [
    {
      id: "pulls.create",
      scope: "repo",
      title: "pulls:command.create",
      keywords: ["pull request", "merge request", "PR", "MR", "review", "relecture"],
      icon: GitPullRequestCreate,
      when: ({ repo }) => repo.headSha !== null,
      run: ({ repo }) => openCreate(repo.id),
    },
  ],
  menus: {
    branch: [
      {
        id: "pulls.fromBranch",
        group: "git",
        order: 40,
        title: "pulls:command.create",
        icon: GitPullRequestCreate,
        when: ({ branch }) => branch.remote === null,
        run: ({ repoId, branch }) => openCreate(repoId, branch.name),
      },
    ],
  },
  background: [ViewName],
});
