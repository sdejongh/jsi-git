import i18n from "i18next";
import { Copy, FolderOpen, Info, SquareTerminal } from "lucide-react";
import { lazy } from "react";
import { toast } from "@/components";
import { defineFeature, navigate } from "@/extensions";
import { openInFileManager, openInTerminal } from "@/ipc/app";
import { ShallowBanner } from "./ShallowBanner";

/**
 * The example to copy when adding a feature. It uses each common extension point once: a view, commands,
 * a shortcut, menu entries, and a banner. See "Adding a feature" in docs/ARCHITECTURE.md.
 */
export default defineFeature({
  id: "repo-info",
  views: [
    {
      id: "repo-info",
      title: "repo-info:title",
      description: "repo-info:description",
      icon: Info,
      nav: "tools",
      order: 90,
      // Lazy, so that the code of a view is only loaded when it is shown.
      component: lazy(() => import("./RepoInfoView")),
    },
  ],
  commands: [
    {
      id: "repo-info.openFolder",
      scope: "repo",
      title: "repo-info:openFolder",
      keywords: ["explorer", "files", "dossier"],
      icon: FolderOpen,
      shortcut: "mod+shift+e",
      run: ({ repo }) => openInFileManager(repo.id),
    },
    {
      id: "repo-info.copyBranch",
      scope: "repo",
      title: "repo-info:copyBranch",
      icon: Copy,
      when: ({ repo }) => repo.branch !== null,
      run: async ({ repo }) => {
        await navigator.clipboard.writeText(repo.branch ?? "");
        toast({ tone: "success", title: i18n.t("repo-info:branchCopied", { name: repo.branch }) });
      },
    },
  ],
  menus: {
    repository: [
      {
        id: "repo-info.folder",
        group: "open",
        order: 10,
        title: "repo-info:openFolder",
        icon: FolderOpen,
        shortcut: "mod+shift+e",
        when: ({ repo }) => !repo.missing,
        run: ({ repo }) => openInFileManager(repo.id),
      },
      {
        id: "repo-info.terminal",
        group: "open",
        order: 20,
        title: "repo-info:openTerminal",
        icon: SquareTerminal,
        when: ({ repo }) => !repo.missing && repo.trusted,
        run: ({ repo }) => openInTerminal(repo.id),
      },
      {
        id: "repo-info.show",
        group: "open",
        order: 30,
        title: "repo-info:title",
        icon: Info,
        when: ({ repo }) => !repo.missing && repo.trusted,
        run: ({ repo }) => navigate("repo-info", {}, repo.id),
      },
    ],
  },
  banners: [{ id: "repo-info.shallow", component: ShallowBanner }],
});
