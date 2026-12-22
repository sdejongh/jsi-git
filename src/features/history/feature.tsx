import { ArrowLeftRight, Copy, FileClock, Rows3, ScrollText } from "lucide-react";
import { lazy, type ReactElement, Suspense } from "react";
import { openDialog } from "@/components";
import { defineFeature } from "@/extensions";
import { getCommit } from "@/ipc/history";
import { CompareDialog } from "./CompareDialog";
import { copyText } from "./clipboard";
import { searchInputId } from "./FilterBar";
import { GoToDialog } from "./GoToDialog";

// They hold the viewer of differences, which is only loaded when needed.
const FileHistoryDialog = lazy(async () => ({
  default: (await import("./FileHistoryDialog")).FileHistoryDialog,
}));
const LineHistoryDialog = lazy(async () => ({
  default: (await import("./LineHistoryDialog")).LineHistoryDialog,
}));
const openLazily = (dialog: ReactElement) => openDialog(<Suspense>{dialog}</Suspense>);

/**
 * The commit graph, its filters and what can be read about commits. Actions that change the repository come
 * from other features, through the `commit`, `stash` and `branch` targets.
 */
export default defineFeature({
  id: "history",
  views: [
    {
      id: "history",
      list: lazy(() => import("./HistoryList")),
      detail: lazy(() => import("./CommitDetail")),
    },
  ],
  commands: [
    {
      id: "history.goto",
      scope: "repo",
      view: "history",
      title: "history:goTo.title",
      shortcut: "mod+g",
      run: ({ repo }) => openDialog(<GoToDialog repoId={repo.id} />),
    },
    {
      id: "history.search",
      scope: "repo",
      view: "history",
      title: "history:filters.search",
      shortcut: "mod+f",
      run: () => document.getElementById(searchInputId)?.focus(),
    },
  ],
  shortcutNotes: [
    { id: "history.parent", binding: "alt+arrowdown", title: "history:shortcut.parent" },
    { id: "history.child", binding: "alt+arrowup", title: "history:shortcut.child" },
  ],
  menus: {
    commit: [
      {
        id: "history.compare",
        group: "open",
        title: (target) => ({
          key: target.commits.length === 2 ? "history:menu.compare" : "history:menu.compareHead",
        }),
        icon: ArrowLeftRight,
        when: (target) => target.commits.length <= 2,
        run: ({ repoId, commits }) => {
          const [newer, older] = commits;
          if (!newer) return;
          // With one commit: from it to HEAD. With two: from the older to the newer.
          void openDialog(
            <CompareDialog repoId={repoId} from={older?.sha ?? newer.sha} to={older ? newer.sha : "HEAD"} />,
          );
        },
      },
      {
        id: "history.copyHash",
        group: "copy",
        order: 1,
        title: "history:menu.copyHash",
        icon: Copy,
        run: ({ commits }) => copyText(commits.map((commit) => commit.sha).join("\n")),
      },
      {
        id: "history.copyMessage",
        group: "copy",
        order: 2,
        title: "history:menu.copyMessage",
        icon: ScrollText,
        when: (target) => target.commits.length === 1,
        run: async ({ repoId, commits }) => {
          const { commit, body } = await getCommit(repoId, (commits[0] as { sha: string }).sha);
          await copyText(body ? `${commit.subject}\n\n${body}` : commit.subject);
        },
      },
    ],
    file: [
      {
        id: "history.fileHistory",
        group: "open",
        title: "history:menu.fileHistory",
        icon: FileClock,
        when: (target) => target.files.length === 1 && target.files[0]?.kind !== "untracked",
        run: ({ repoId, files, sha }) =>
          openLazily(<FileHistoryDialog repoId={repoId} path={files[0]?.path ?? ""} revision={sha} />),
      },
      {
        id: "history.lineHistory",
        group: "open",
        title: "history:menu.lineHistory",
        icon: Rows3,
        when: (target) => target.files.length === 1 && target.files[0]?.kind !== "untracked",
        run: ({ repoId, files, sha }) =>
          openLazily(<LineHistoryDialog repoId={repoId} path={files[0]?.path ?? ""} revision={sha} />),
      },
    ],
  },
});
