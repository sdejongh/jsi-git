import { History, LifeBuoy, ShieldCheck } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate, type RepoCommand } from "@/extensions";

const viewId = "reflog";

const open = (
  tab: "reflog" | "lost" | "points",
  icon: RepoCommand["icon"],
  keywords: string[],
): RepoCommand => ({
  id: `recovery.${tab}`,
  scope: "repo",
  title: `recovery:command.${tab}`,
  icon,
  keywords,
  run: ({ repo }) => navigate(viewId, { tab }, repo.id),
});

/** Finding again what is not in the history any more. */
export default defineFeature({
  id: "recovery",
  views: [{ id: viewId, component: lazy(() => import("./RecoveryView")) }],
  commands: [
    open("reflog", History, ["reflog", "undo", "recover", "récupérer"]),
    open("lost", LifeBuoy, ["fsck", "dangling", "recover", "perdu", "récupérer"]),
    open("points", ShieldCheck, ["undo", "journal", "restore", "annuler", "restaurer"]),
  ],
  menus: {
    branch: [
      {
        id: "recovery.past",
        group: "open",
        order: 60,
        title: "recovery:menu.past",
        icon: History,
        run: ({ repoId, branch }) => navigate(viewId, { reference: branch.fullName }, repoId),
      },
    ],
  },
});
