import { ClipboardCopy, FileDown, MessageSquareText, PackagePlus, Send } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate, type RepoCommand } from "@/extensions";
import { copyAsPatch } from "./copy";
import { asSeries } from "./patch";

const viewId = "patches";

const open = (tab: string, icon: RepoCommand["icon"], keywords: string[]): RepoCommand => ({
  id: `patches.${tab}`,
  scope: "repo",
  title: `patches:command.${tab}`,
  icon,
  keywords,
  run: ({ repo }) => navigate(viewId, { tab }, repo.id),
});

/** Commits as files and mails, in both directions. */
export default defineFeature({
  id: "patches",
  views: [{ id: viewId, component: lazy(() => import("./PatchesView")) }],
  commands: [
    open("apply", PackagePlus, ["patch", "diff", "am", "mailbox"]),
    open("export", FileDown, ["patch", "format-patch"]),
    open("request", MessageSquareText, ["request-pull", "pull request"]),
    open("send", Send, ["send-email", "imap", "mail"]),
  ],
  menus: {
    commit: [
      {
        id: "patches.copy",
        group: "copy",
        order: 20,
        title: "patches:menu.copy",
        icon: ClipboardCopy,
        when: ({ commits }) => commits.length <= 100 && commits.every(({ parents }) => parents.length < 2),
        run: ({ repoId, commits }) => copyAsPatch(repoId, commits),
      },
      {
        id: "patches.export",
        group: "copy",
        order: 30,
        title: ({ commits }) => ({ key: "patches:menu.export", values: { count: commits.length } }),
        icon: FileDown,
        when: ({ commits }) => asSeries(commits) !== null,
        run: ({ repoId, commits }) => navigate(viewId, { tab: "export", series: asSeries(commits) }, repoId),
      },
    ],
  },
});
