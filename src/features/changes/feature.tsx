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
  shortcutNotes: [
    { id: "diff.nextBlock", binding: "n", title: "diff:shortcuts.nextBlock" },
    { id: "diff.previousBlock", binding: "p", title: "diff:shortcuts.previousBlock" },
    { id: "diff.reveal", binding: "e", title: "diff:shortcuts.reveal" },
  ],
});
