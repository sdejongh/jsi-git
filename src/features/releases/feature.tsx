import { PackageCheck } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate } from "@/extensions";
import { useSettings } from "@/stores/settings";
import { openCreate } from "./actions";

/** Versions announced on the platform, each made from a tag. */
export default defineFeature({
  id: "releases",
  views: [
    {
      id: "releases",
      title: "releases:title",
      description: "releases:description",
      icon: PackageCheck,
      nav: "tools",
      order: 6,
      list: lazy(() => import("./ReleaseList")),
      detail: lazy(() => import("./ReleaseDetail")),
    },
  ],
  commands: [
    {
      id: "releases.create",
      scope: "repo",
      title: "releases:create.title",
      keywords: ["release", "version", "publish", "publier"],
      icon: PackageCheck,
      run: ({ repo }) => openCreate(repo.id),
    },
    {
      id: "releases.show",
      scope: "repo",
      title: "releases:command",
      keywords: ["release", "version"],
      icon: PackageCheck,
      run: ({ repo }) => navigate("releases", {}, repo.id),
    },
  ],
  menus: {
    tag: [
      {
        id: "releases.create",
        group: "git",
        order: 20,
        title: "releases:create.fromTag",
        icon: PackageCheck,
        when: () => useSettings.getState().forge.accounts.length > 0,
        run: ({ repoId, tag }) => openCreate(repoId, tag.name),
      },
    ],
  },
});
