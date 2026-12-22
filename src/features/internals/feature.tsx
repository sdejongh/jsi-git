import { Boxes, GitFork, Repeat2, Search } from "lucide-react";
import { lazy } from "react";
import { openDialog } from "@/components";
import { defineFeature, navigate } from "@/extensions";
import { inspect, viewId } from "./actions";
import { GraftDialog } from "./ReplaceDialogs";

/** Objects, refs, the index, and the replacements. */
export default defineFeature({
  id: "internals",
  views: [
    {
      id: viewId,
      nav: "tools",
      order: 75,
      icon: Boxes,
      title: "internals:title",
      description: "internals:description",
      component: lazy(() => import("./InternalsView")),
    },
  ],
  commands: [
    {
      id: "internals.objects",
      scope: "repo",
      title: "internals:command.objects",
      icon: Search,
      keywords: ["cat-file", "blob", "tree", "object", "objet", "rev-parse"],
      run: ({ repo }) => navigate(viewId, { tab: "objects" }, repo.id),
    },
    {
      id: "internals.refs",
      scope: "repo",
      title: "internals:command.refs",
      icon: Boxes,
      keywords: ["update-ref", "symbolic-ref", "HEAD", "référence"],
      run: ({ repo }) => navigate(viewId, { tab: "refs" }, repo.id),
    },
    {
      id: "internals.replacements",
      scope: "repo",
      title: "internals:command.replacements",
      icon: Repeat2,
      keywords: ["replace", "graft", "greffe", "remplacer"],
      run: ({ repo }) => navigate(viewId, { tab: "replacements" }, repo.id),
    },
  ],
  menus: {
    commit: [
      {
        id: "internals.inspect",
        group: "open",
        order: 90,
        title: "internals:inspect",
        icon: Search,
        when: ({ commits }) => commits.length === 1,
        run: ({ repoId, commits: [commit] }) => commit && inspect(repoId, commit.sha),
      },
      {
        id: "internals.graft",
        group: "edit",
        order: 90,
        title: "internals:graft.menu",
        icon: GitFork,
        when: ({ commits }) => commits.length === 1,
        run: ({ repoId, commits: [commit] }) =>
          commit && openDialog(<GraftDialog repoId={repoId} commit={commit.sha} parents={commit.parents} />),
      },
    ],
    tag: [
      {
        id: "internals.inspect",
        group: "open",
        order: 90,
        title: "internals:inspect",
        icon: Search,
        run: ({ repoId, tag }) => inspect(repoId, tag.fullName),
      },
    ],
  },
});
