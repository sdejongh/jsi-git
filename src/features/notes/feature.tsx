import { StickyNote } from "lucide-react";
import { lazy } from "react";
import { defineFeature, navigate } from "@/extensions";
import { openNote } from "./actions";
import { CommitNotes, NoteMark } from "./CommitNotes";

/** Texts attached to commits without changing them. */
export default defineFeature({
  id: "notes",
  views: [
    {
      id: "notes",
      nav: "tools",
      order: 62,
      icon: StickyNote,
      title: "notes:title",
      description: "notes:purpose",
      component: lazy(() => import("./NotesView")),
    },
  ],
  commands: [
    {
      id: "notes.open",
      scope: "repo",
      title: "notes:command",
      icon: StickyNote,
      keywords: ["note", "annotation", "comment", "commentaire"],
      run: ({ repo }) => navigate("notes", {}, repo.id),
    },
  ],
  menus: {
    commit: [
      {
        id: "notes.write",
        group: "edit",
        order: 60,
        title: "notes:menu",
        icon: StickyNote,
        when: ({ commits }) => commits.length === 1,
        run: ({ repoId, commits: [commit] }) => commit && openNote(repoId, commit.sha, commit.subject),
      },
    ],
  },
  decorations: { commit: [{ id: "notes.mark", order: 50, component: NoteMark }] },
  slots: { "history.commit": [{ id: "notes.text", order: 90, component: CommitNotes }] },
});
