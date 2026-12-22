import { ScrollText } from "lucide-react";
import { lazy } from "react";
import { defineFeature, type Targets } from "@/extensions";
import { openBlame } from "@/extensions/links";
import { viewId } from "./store";

const only = ({ files }: Targets["file"]) => (files.length === 1 ? files[0] : undefined);

/** Who last changed each line of a file, and why. */
export default defineFeature({
  id: "blame",
  views: [
    {
      id: viewId,
      title: "blame:title",
      description: "blame:description",
      icon: ScrollText,
      nav: "hidden",
      component: lazy(() => import("./BlameView")),
    },
  ],
  shortcutNotes: [
    { id: "blame.before", binding: "p", title: "blame:shortcut.before" },
    { id: "blame.back", binding: "backspace", title: "blame:shortcut.back" },
    { id: "blame.commit", binding: "enter", title: "blame:shortcut.commit" },
  ],
  menus: {
    file: [
      {
        id: "blame.file",
        group: "open",
        order: 15,
        title: "blame:menu",
        icon: ScrollText,
        when: (target) => {
          const file = only(target);
          return (
            file !== undefined &&
            file.kind !== "deleted" &&
            file.kind !== "untracked" &&
            !file.path.endsWith("/")
          );
        },
        run: (target) =>
          openBlame(target.repoId, { path: only(target)?.path ?? "", revision: target.sha ?? null }),
      },
    ],
  },
});
