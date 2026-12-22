import { AtSign, SlidersHorizontal, SquareTerminal, UserRound } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate, type RepoCommand } from "@/extensions";

const viewId = "config";

const open = (tab: string, icon: RepoCommand["icon"], keywords: string[]): RepoCommand => ({
  id: `config.${tab}`,
  scope: "repo",
  title: `config:commands.${tab}`,
  icon,
  keywords,
  run: ({ repo }) => navigate(viewId, { tab }, repo.id),
});

/** The settings of git, for a repository or for the user. */
export default defineFeature({
  id: "config",
  views: [
    {
      id: viewId,
      nav: "tools",
      order: 65,
      icon: SlidersHorizontal,
      title: "config:title",
      description: "config:description",
      component: lazy(() => import("./ConfigView")),
    },
  ],
  settings: [
    {
      id: "git-config",
      title: "config:panel.title",
      icon: UserRound,
      order: 28,
      component: lazy(() => import("./GlobalPanel")),
    },
  ],
  commands: [
    open("everyday", SlidersHorizontal, ["config", "settings", "réglages", "signature", "gpg", "crlf"]),
    open("profiles", UserRound, ["identity", "user.name", "user.email", "identité", "profil"]),
    open("aliases", SquareTerminal, ["alias", "shortcut", "raccourci"]),
    open("all", SlidersHorizontal, ["config", "gitconfig", "include", "gitattributes"]),
    open("mailmap", AtSign, ["mailmap", "authors", "auteurs"]),
  ],
});
