import { FolderCheck, RotateCcw } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate } from "@/extensions";
import { disable } from "./actions";

/** Only a part of the files, or of the history, on this computer. */
export default defineFeature({
  id: "sparse",
  views: [
    {
      id: "sparse",
      title: "sparse:title",
      description: "sparse:description",
      icon: FolderCheck,
      nav: "tools",
      order: 25,
      component: lazy(() => import("./SparseView")),
    },
  ],
  commands: [
    {
      id: "sparse.open",
      scope: "repo",
      title: "sparse:command",
      keywords: ["sparse", "checkout", "partial", "monorepo"],
      icon: FolderCheck,
      run: ({ repo }) => navigate("sparse", {}, repo.id),
    },
    {
      id: "sparse.disable",
      scope: "repo",
      title: "sparse:disable.open",
      keywords: ["sparse", "checkout"],
      icon: RotateCcw,
      when: ({ repo }) => !repo.bare,
      run: ({ repo }) => disable(repo.id),
    },
  ],
});
