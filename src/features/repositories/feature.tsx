import { FolderDown, FolderPlus, FolderSearch } from "lucide-react";
import { openDialog } from "@/components";
import { defineFeature } from "@/extensions";
import { AddDialog, CloneDialog, CreateDialog } from "./dialogs";

/** Adding repositories. The ids are used by the sidebar and the first-run screen. */
export default defineFeature({
  id: "repositories",
  commands: [
    {
      id: "repo.add",
      scope: "app",
      title: "repositories:add.title",
      icon: FolderSearch,
      shortcut: "mod+o",
      run: () => openDialog(<AddDialog />),
    },
    {
      id: "repo.clone",
      scope: "app",
      title: "repositories:clone.title",
      keywords: ["download", "télécharger"],
      icon: FolderDown,
      run: () => openDialog(<CloneDialog />),
    },
    {
      id: "repo.create",
      scope: "app",
      title: "repositories:create.title",
      keywords: ["init", "new"],
      icon: FolderPlus,
      run: () => openDialog(<CreateDialog />),
    },
  ],
});
