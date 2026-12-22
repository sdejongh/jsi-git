import { CirclePlay } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate } from "@/extensions";
import { useSettings } from "@/stores/settings";
import { BranchStatus, CommitStatus } from "./Decorations";

/** What the platform builds and tests. */
export default defineFeature({
  id: "ci",
  views: [
    {
      id: "ci",
      title: "ci:title",
      description: "ci:description",
      icon: CirclePlay,
      nav: "tools",
      order: 5,
      list: lazy(() => import("./RunList")),
      detail: lazy(() => import("./RunDetail")),
    },
  ],
  commands: [
    {
      id: "ci.show",
      scope: "repo",
      title: "ci:command",
      keywords: ["CI", "actions", "pipeline", "workflow", "build", "tests"],
      icon: CirclePlay,
      run: ({ repo }) => navigate("ci", {}, repo.id),
    },
  ],
  detailTabs: {
    commit: [
      {
        id: "ci.checks",
        title: "ci:checks",
        icon: CirclePlay,
        order: 50,
        when: ({ commits }) => commits.length === 1 && useSettings.getState().forge.accounts.length > 0,
        component: lazy(() => import("./CommitChecks")),
      },
    ],
  },
  decorations: {
    commit: [{ id: "ci.status", order: 10, component: CommitStatus }],
    branch: [{ id: "ci.status", order: 10, component: BranchStatus }],
  },
});
