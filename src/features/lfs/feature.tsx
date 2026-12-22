import { FileBox, HardDriveDownload } from "lucide-react";
import { lazy } from "react";
import { defineFeature } from "@/extensions";
import { openTrack, pull } from "./actions";

/** Large files kept beside the history, with Git LFS. */
export default defineFeature({
  id: "lfs",
  views: [{ id: "lfs", component: lazy(() => import("./LfsView")) }],
  commands: [
    {
      id: "lfs.track",
      scope: "repo",
      title: "lfs:track.command",
      keywords: ["lfs", "track", "large"],
      icon: FileBox,
      run: ({ repo }) => openTrack(repo.id),
    },
    {
      id: "lfs.pull",
      scope: "repo",
      title: "lfs:pull.command",
      keywords: ["lfs", "pull", "large"],
      icon: HardDriveDownload,
      run: ({ repo }) => pull(repo.id, null),
    },
  ],
  menus: {
    file: [
      {
        id: "lfs.trackFile",
        group: "git",
        order: 90,
        title: "lfs:track.file",
        icon: FileBox,
        // Once committed, a file is moved by a migration instead.
        when: ({ files, area }) => area === "unstaged" && files.length === 1 && files[0]?.kind === null,
        run: ({ repoId, files: [file] }) => file && openTrack(repoId, file.path),
      },
    ],
  },
});
