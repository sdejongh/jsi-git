import {
  ArrowDownToLine,
  CheckCheck,
  Copy,
  Download,
  ExternalLink,
  FolderMinus,
  FolderTree,
  Link2,
  Package,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Split,
  Terminal,
  Trash2,
  Upload,
} from "lucide-react";
import { lazy } from "react";
import type { Submodule } from "@/bindings/Submodule";
import type { Subtree } from "@/bindings/Subtree";
import { defineFeature } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { hasSubtree } from "@/ipc/subtree";
import type { RepoId } from "@/ipc/types";
import {
  deinit,
  fetchAll,
  init,
  openAdd,
  openForeach,
  openSettings,
  openSubmodule,
  openUpdate,
  record,
  remove,
  sync,
  update,
} from "./actions";
import { isAbsent } from "./model";
import { sayNoSubtree } from "./noSubtree";
import { sourceOf } from "./sources";
import { openSubtree } from "./subtreeActions";

declare module "@/extensions/types" {
  interface Targets {
    submodule: { repoId: RepoId; submodule: Submodule };
    subtree: { repoId: RepoId; subtree: Subtree };
  }
}

/** A submodule of a submodule only changes from the repository that contains it. */
const isDirect = ({ submodule }: { submodule: Submodule }) => submodule.depth === 0;
const isHere = ({ submodule }: { submodule: Submodule }) => !isAbsent(submodule);

/** Other projects inside this one: as submodules, or copied in with git subtree. */
export default defineFeature({
  id: "submodules",
  views: [
    {
      id: "submodules",
      list: lazy(() => import("./ModuleList")),
      detail: lazy(() => import("./ModuleDetail")),
    },
  ],
  commands: [
    {
      id: "submodule.add",
      scope: "repo",
      title: "submodules:add.command",
      keywords: ["submodule", "sous-module"],
      icon: Package,
      run: ({ repo }) => openAdd(repo.id),
    },
    {
      id: "submodule.update",
      scope: "repo",
      title: "submodules:update.openAll",
      keywords: ["submodule", "update", "sous-module"],
      icon: Download,
      run: ({ repo }) => openUpdate(repo.id),
    },
    {
      id: "submodule.fetch",
      scope: "repo",
      title: "submodules:fetch.open",
      keywords: ["submodule", "fetch", "sous-module"],
      icon: ArrowDownToLine,
      run: ({ repo }) => fetchAll(repo.id),
    },
    {
      id: "submodule.foreach",
      scope: "repo",
      title: "submodules:foreach.open",
      keywords: ["submodule", "foreach", "sous-module"],
      icon: Terminal,
      run: ({ repo }) => openForeach(repo.id),
    },
    {
      id: "subtree.add",
      scope: "repo",
      title: "submodules:subtree.add.open",
      keywords: ["subtree"],
      icon: FolderTree,
      run: async ({ repo }) => ((await hasSubtree(repo.id)) ? openSubtree(repo.id, "add") : sayNoSubtree()),
    },
  ],
  menus: {
    submodule: [
      {
        id: "submodule.open",
        group: "open",
        title: "submodules:open",
        icon: ExternalLink,
        when: isHere,
        run: ({ repoId, submodule }) => openSubmodule(repoId, submodule),
      },
      {
        id: "submodule.settings",
        group: "edit",
        title: "submodules:settings.open",
        icon: Settings2,
        when: (target) => isDirect(target) && target.submodule.url !== null,
        run: ({ repoId, submodule }) => openSettings(repoId, submodule),
      },
      {
        id: "submodule.recorded",
        group: "git",
        order: 1,
        title: ({ submodule }) => ({
          key: isAbsent(submodule) ? "submodules:download" : "submodules:update.toRecorded",
        }),
        icon: RotateCcw,
        when: (target) =>
          isDirect(target) && (!isHere(target) || target.submodule.state === "differentCommit"),
        run: ({ repoId, submodule }) => update(repoId, [submodule.path]),
      },
      {
        id: "submodule.record",
        group: "git",
        order: 2,
        title: "submodules:record.open",
        icon: CheckCheck,
        when: (target) => isDirect(target) && target.submodule.state === "differentCommit",
        run: ({ repoId, submodule }) => record(repoId, submodule),
      },
      {
        id: "submodule.latest",
        group: "git",
        order: 3,
        title: "submodules:update.toLatest",
        icon: ArrowDownToLine,
        when: isDirect,
        run: ({ repoId, submodule }) =>
          update(repoId, [submodule.path], { init: true, recursive: true, remote: true }),
      },
      {
        id: "submodule.updateWith",
        group: "git",
        order: 4,
        title: "submodules:update.open",
        icon: SlidersHorizontal,
        when: isDirect,
        run: ({ repoId, submodule }) => openUpdate(repoId, submodule),
      },
      {
        id: "submodule.init",
        group: "git",
        order: 5,
        title: "submodules:init.open",
        icon: Link2,
        when: (target) => isDirect(target) && target.submodule.state === "notInitialized",
        run: ({ repoId, submodule }) => init(repoId, [submodule.path]),
      },
      {
        id: "submodule.sync",
        group: "git",
        order: 6,
        title: "submodules:sync.open",
        icon: Link2,
        when: (target) => isDirect(target) && target.submodule.configuredUrl !== null,
        run: ({ repoId, submodule }) => sync(repoId, [submodule.path]),
      },
      {
        id: "submodule.copy",
        group: "copy",
        title: "submodules:copyUrl",
        icon: Copy,
        when: ({ submodule }) => submodule.url !== null,
        run: ({ submodule }) => copyText(submodule.url ?? ""),
      },
      {
        id: "submodule.deinit",
        group: "danger",
        order: 1,
        title: "submodules:deinit.open",
        icon: FolderMinus,
        when: (target) => isDirect(target) && isHere(target),
        run: ({ repoId, submodule }) => deinit(repoId, submodule),
      },
      {
        id: "submodule.remove",
        group: "danger",
        order: 2,
        title: "submodules:remove.open",
        icon: Trash2,
        shortcut: "delete",
        when: isDirect,
        run: ({ repoId, submodule }) => remove(repoId, submodule),
      },
    ],
    subtree: [
      {
        id: "subtree.pull",
        group: "git",
        order: 1,
        title: "submodules:subtree.pull.open",
        icon: ArrowDownToLine,
        run: ({ repoId, subtree }) => openKnown(repoId, "pull", subtree),
      },
      {
        id: "subtree.push",
        group: "git",
        order: 2,
        title: "submodules:subtree.push.open",
        icon: Upload,
        run: ({ repoId, subtree }) => openKnown(repoId, "push", subtree),
      },
      {
        id: "subtree.split",
        group: "git",
        order: 3,
        title: "submodules:subtree.split.open",
        icon: Split,
        run: ({ repoId, subtree }) => openKnown(repoId, "split", subtree),
      },
    ],
  },
});

/** Opens a dialog on a subtree with the address used the last time, or says that the program is missing. */
async function openKnown(repoId: RepoId, action: "pull" | "push" | "split", { prefix, squash }: Subtree) {
  if (!(await hasSubtree(repoId))) return sayNoSubtree();
  return openSubtree(repoId, action, { prefix, squash, ...sourceOf(repoId, prefix) });
}
