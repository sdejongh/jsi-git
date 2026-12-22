import { lazy } from "react";
import { defineFeature } from "@/extensions";

/** Read-only starting point: the graph and the detail of a commit. Filters and commit actions belong here. */
export default defineFeature({
  id: "history",
  views: [
    {
      id: "history",
      list: lazy(() => import("./CommitList")),
      detail: lazy(() => import("./CommitDetail")),
    },
  ],
});
