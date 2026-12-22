import { Package } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate } from "@/extensions";

/** History in one file, without a server. */
export default defineFeature({
  id: "bundles",
  views: [
    {
      id: "bundles",
      title: "bundles:title",
      description: "bundles:description",
      icon: Package,
      nav: "tools",
      order: 65,
      component: lazy(() => import("./BundlesView")),
    },
  ],
  commands: [
    {
      id: "bundle.open",
      scope: "repo",
      title: "bundles:command",
      keywords: ["bundle", "file", "backup", "sauvegarde", "offline"],
      icon: Package,
      run: ({ repo }) => navigate("bundles", {}, repo.id),
    },
  ],
});
