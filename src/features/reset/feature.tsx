import { RotateCcw } from "lucide-react";
import { openDialog } from "@/components";
import { defineFeature } from "@/extensions";
import { getRepository } from "@/ipc/repo";
import { ResetDialog } from "./ResetDialog";

/** Moving a branch to another commit, with a clear view of what happens to the files. */
export default defineFeature({
  id: "reset",
  commands: [
    {
      id: "reset.open",
      scope: "repo",
      title: "reset:command.open",
      keywords: ["reset", "hard", "soft", "mixed", "uncommit", "revenir"],
      icon: RotateCcw,
      when: ({ repo }) => repo.headSha !== null,
      run: ({ repo }) => openDialog(<ResetDialog repoId={repo.id} revision={null} />),
    },
  ],
  menus: {
    commit: [
      {
        id: "reset.here",
        group: "danger",
        order: 90,
        title: ({ repoId }) => ({
          key: "reset:menu.here",
          values: { branch: getRepository(repoId)?.branch ?? "HEAD" },
        }),
        icon: RotateCcw,
        when: ({ repoId, commits }) =>
          commits.length === 1 && (getRepository(repoId)?.headSha ?? null) !== null,
        run: ({ repoId, commits }) =>
          openDialog(<ResetDialog repoId={repoId} revision={commits[0]?.sha ?? "HEAD"} />),
      },
    ],
  },
});
