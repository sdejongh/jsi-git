import { ArrowLeftRight } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate } from "@/extensions";

/** Other version control systems, files of history, and direct sharing. */
export default defineFeature({
  id: "interop",
  views: [
    {
      id: "interop",
      nav: "tools",
      order: 77,
      icon: ArrowLeftRight,
      title: "interop:title",
      description: "interop:description",
      component: lazy(() => import("./InteropView")),
    },
  ],
  commands: [
    {
      id: "interop.open",
      scope: "repo",
      title: "interop:command",
      icon: ArrowLeftRight,
      keywords: [
        "svn",
        "subversion",
        "perforce",
        "p4",
        "cvs",
        "fast-export",
        "fast-import",
        "daemon",
        "instaweb",
      ],
      run: ({ repo }) => navigate("interop", {}, repo.id),
    },
  ],
});
