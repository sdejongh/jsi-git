import { TextSearch } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate } from "@/extensions";
import { openSearch } from "@/extensions/links";
import { patternInputId, viewId } from "./store";

/** Searching the content of the files, and the way to search the history. */
export default defineFeature({
  id: "search",
  views: [
    {
      id: viewId,
      title: "search:title",
      description: "search:description",
      icon: TextSearch,
      nav: "main",
      order: 65,
      component: lazy(() => import("./SearchView")),
    },
  ],
  commands: [
    {
      id: "search.open",
      scope: "repo",
      title: "search:command",
      keywords: ["grep", "find", "chercher", "trouver"],
      icon: TextSearch,
      shortcut: "mod+shift+g",
      run: ({ repo }) => {
        navigate(viewId, {}, repo.id);
        document.getElementById(patternInputId)?.focus();
      },
    },
  ],
  menus: {
    commit: [
      {
        id: "search.inCommit",
        group: "open",
        order: 21,
        title: "search:menu.inCommit",
        icon: TextSearch,
        when: (target) => target.commits.length === 1,
        run: ({ repoId, commits }) => openSearch(repoId, commits[0]?.sha ?? null),
      },
    ],
  },
});
