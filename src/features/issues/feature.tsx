import { CircleDot } from "lucide-react";
import { lazy } from "react";
import { defineFeature } from "@/extensions";
import { openCreate } from "./actions";

/** Bugs and ideas recorded on the platform of the repository. */
export default defineFeature({
  id: "issues",
  views: [
    {
      id: "issues",
      list: lazy(() => import("./IssueList")),
      detail: lazy(() => import("./IssueDetail")),
    },
  ],
  commands: [
    {
      id: "issues.create",
      scope: "repo",
      title: "issues:create.title",
      keywords: ["issue", "bug", "ticket", "idea", "idée", "anomalie"],
      icon: CircleDot,
      run: ({ repo }) => openCreate(repo.id),
    },
  ],
});
