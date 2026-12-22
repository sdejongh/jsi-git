import { Webhook } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate } from "@/extensions";

/** The programs git runs around its operations. None is ever run without git, or the user, asking for it. */
export default defineFeature({
  id: "hooks",
  views: [
    {
      id: "hooks",
      nav: "tools",
      order: 66,
      icon: Webhook,
      title: "hooks:title",
      description: "hooks:purpose",
      list: lazy(() => import("./HookList")),
      detail: lazy(() => import("./HookDetail")),
    },
  ],
  commands: [
    {
      id: "hooks.open",
      scope: "repo",
      title: "hooks:command",
      icon: Webhook,
      keywords: ["hook", "pre-commit", "commit-msg", "pre-push", "script", "hooksPath"],
      run: ({ repo }) => navigate("hooks", {}, repo.id),
    },
  ],
});
