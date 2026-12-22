import { lazy } from "react";
import { defineFeature } from "@/extensions";
import { ChangesBadge } from "./ChangesBadge";
import { ChooseFile } from "./ChooseFile";

/** Read-only starting point: lists changes and shows a diff. Staging and committing belong here. */
export default defineFeature({
  id: "changes",
  views: [
    {
      id: "changes",
      badge: ChangesBadge,
      list: lazy(() => import("./ChangesList")),
      detail: lazy(() => import("./FileDiff")),
      emptyDetail: ChooseFile,
    },
  ],
});
