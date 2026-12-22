import { ShieldCheck, Sparkles, Weight, Wrench } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate, type RepoCommand } from "@/extensions";
import { cleanUp } from "./actions";

const viewId = "maintenance";

const open = (tab: string, icon: RepoCommand["icon"], keywords: string[]): RepoCommand => ({
  id: `maintenance.${tab}`,
  scope: "repo",
  title: `maintenance:command.${tab}`,
  icon,
  keywords,
  run: ({ repo }) => navigate(viewId, { tab }, repo.id),
});

/** Size, health and speed of a repository. */
export default defineFeature({
  id: "maintenance",
  views: [{ id: viewId, component: lazy(() => import("./MaintenanceView")) }],
  commands: [
    {
      id: "maintenance.cleanUp",
      scope: "repo",
      title: "maintenance:command.cleanUp",
      icon: Sparkles,
      keywords: ["gc", "repack", "clean", "nettoyer"],
      run: ({ repo }) => cleanUp(repo.id),
    },
    open("integrity", ShieldCheck, ["fsck", "check", "vérifier", "corruption"]),
    open("largest", Weight, ["size", "big", "taille", "volumineux"]),
    open("automatic", Wrench, ["schedule", "fsmonitor", "scalar", "speed", "vitesse", "planifier"]),
    open("steps", Wrench, ["gc", "repack", "prune", "pack-refs", "commit-graph", "multi-pack-index"]),
    open("reports", Wrench, ["diagnose", "bugreport", "bug", "diagnostic"]),
  ],
});
