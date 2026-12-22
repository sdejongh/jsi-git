import { Archive, Download, FolderTree, GitCompare, History, ListFilter } from "lucide-react";
import { lazy, type ReactElement, Suspense } from "react";
import { openDialog } from "@/components";
import { defineFeature, type Targets } from "@/extensions";
import { openFile } from "@/extensions/links";
import { filterInputId } from "./ids";
import { viewId } from "./store";

// The dialogs hold the pickers and the viewer of differences: loaded when first opened.
const SaveDialog = lazy(async () => ({ default: (await import("./SaveDialog")).SaveDialog }));
const RestoreDialog = lazy(async () => ({ default: (await import("./RestoreDialog")).RestoreDialog }));
const CompareDialog = lazy(async () => ({ default: (await import("./CompareDialog")).CompareDialog }));
const ArchiveDialog = lazy(async () => ({ default: (await import("./ArchiveDialog")).ArchiveDialog }));
const openLazily = (dialog: ReactElement) => openDialog(<Suspense>{dialog}</Suspense>);

/** The single file of a target that still exists in its version. */
const only = ({ files }: Targets["file"]) =>
  files.length === 1 && files[0]?.kind !== "deleted" ? files[0] : undefined;
/** A version that is not the one on disk. */
const ofRevision = (target: Targets["file"]) =>
  target.area === "revision" && target.sha !== undefined && only(target) !== undefined;

/** The files of the project, now or at any revision. */
export default defineFeature({
  id: "files",
  views: [
    {
      id: viewId,
      list: lazy(() => import("./FilesList")),
      detail: lazy(() => import("./FileView")),
      emptyDetail: lazy(async () => ({ default: (await import("./FileView")).NoFile })),
    },
  ],
  commands: [
    {
      id: "files.export",
      scope: "repo",
      title: "files:export.title",
      keywords: ["archive", "zip", "tar", "exporter"],
      icon: Archive,
      run: ({ repo }) => openLazily(<ArchiveDialog repoId={repo.id} revision={null} />),
    },
    {
      id: "files.filter",
      scope: "repo",
      view: viewId,
      title: "files:filter",
      icon: ListFilter,
      shortcut: "mod+f",
      when: ({ viewId: current }) => current === viewId,
      run: () => document.getElementById(filterInputId)?.focus(),
    },
  ],
  menus: {
    file: [
      {
        id: "files.show",
        group: "open",
        order: 20,
        title: "files:menu.show",
        icon: FolderTree,
        when: (target, ctx) => ctx.viewId !== viewId && only(target) !== undefined,
        run: (target) => openFile(target.repoId, { path: only(target)?.path, revision: target.sha ?? null }),
      },
      {
        id: "files.compare",
        group: "open",
        order: 30,
        title: "files:menu.compare",
        icon: GitCompare,
        when: (target) => only(target) !== undefined && only(target)?.kind !== "untracked",
        run: (target) =>
          openLazily(
            <CompareDialog
              repoId={target.repoId}
              revision={target.sha ?? null}
              path={only(target)?.path ?? ""}
            />,
          ),
      },
      {
        id: "files.save",
        group: "git",
        order: 10,
        title: "files:menu.save",
        icon: Download,
        when: ofRevision,
        run: (target) =>
          openLazily(
            <SaveDialog repoId={target.repoId} revision={target.sha ?? ""} path={only(target)?.path ?? ""} />,
          ),
      },
      {
        id: "files.restore",
        group: "git",
        order: 11,
        title: "files:menu.restore",
        icon: History,
        when: ofRevision,
        run: (target) =>
          openLazily(
            <RestoreDialog
              repoId={target.repoId}
              revision={target.sha ?? ""}
              path={only(target)?.path ?? ""}
            />,
          ),
      },
    ],
    commit: [
      {
        id: "files.browse",
        group: "open",
        order: 20,
        title: "files:menu.browse",
        icon: FolderTree,
        when: (target) => target.commits.length === 1,
        run: ({ repoId, commits }) => openFile(repoId, { revision: commits[0]?.sha ?? null }),
      },
    ],
  },
});
