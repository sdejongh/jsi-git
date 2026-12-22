import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Cloud,
  CloudDownload,
  CloudOff,
  Copy,
  Pencil,
  PencilLine,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { lazy } from "react";
import { defineDropAction, defineFeature } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import {
  fetchOne,
  openAdd,
  openEdit,
  openFetch,
  openPull,
  openPush,
  openRename,
  prune,
  remove,
} from "./actions";
import { maskUrl } from "./model";

/** The servers a repository knows, and the detailed ways to fetch, pull and push. */
export default defineFeature({
  id: "remotes",
  views: [
    {
      id: "remotes",
      title: "remotes:title",
      description: "remotes:description",
      icon: Cloud,
      nav: "tools",
      order: 5,
      list: lazy(() => import("./RemoteList")),
      detail: lazy(() => import("./RemoteDetail")),
    },
  ],
  commands: [
    {
      id: "remotes.push",
      scope: "repo",
      title: "remotes:push.open",
      keywords: ["push", "force", "lease", "envoyer"],
      icon: ArrowUpFromLine,
      syncMenu: 3,
      when: ({ repo }) => repo.headSha !== null,
      run: ({ repo }) => openPush(repo.id),
    },
    {
      id: "remotes.pull",
      scope: "repo",
      title: "remotes:pull.open",
      keywords: ["pull", "rebase", "récupérer"],
      icon: ArrowDownToLine,
      syncMenu: 2,
      when: ({ repo }) => repo.branch !== null,
      run: ({ repo }) => openPull(repo.id),
    },
    {
      id: "remotes.fetch",
      scope: "repo",
      title: "remotes:fetch.open",
      keywords: ["fetch", "prune", "shallow"],
      icon: CloudDownload,
      syncMenu: 1,
      run: ({ repo }) => openFetch(repo.id),
    },
    {
      id: "remotes.add",
      scope: "repo",
      title: "remotes:add.title",
      icon: Plus,
      run: ({ repo }) => openAdd(repo.id),
    },
  ],
  menus: {
    remote: [
      {
        id: "remotes.fetchOne",
        group: "git",
        order: 1,
        title: "remotes:fetch.submit",
        icon: RefreshCw,
        run: ({ repoId, remote }) => fetchOne(repoId, remote.name),
      },
      {
        id: "remotes.fetchWith",
        group: "git",
        order: 2,
        title: "remotes:fetch.open",
        icon: CloudDownload,
        run: ({ repoId, remote }) => openFetch(repoId, remote.name),
      },
      {
        id: "remotes.prune",
        group: "git",
        order: 3,
        title: "remotes:menu.prune",
        icon: CloudOff,
        run: ({ repoId, remote }) => prune(repoId, remote.name),
      },
      {
        id: "remotes.edit",
        group: "edit",
        order: 1,
        title: "remotes:menu.edit",
        icon: Pencil,
        run: ({ repoId, remote }) => openEdit(repoId, remote),
      },
      {
        id: "remotes.rename",
        group: "edit",
        order: 2,
        title: "remotes:menu.rename",
        icon: PencilLine,
        run: ({ repoId, remote }) => openRename(repoId, remote),
      },
      {
        id: "remotes.copyUrl",
        group: "copy",
        title: "remotes:menu.copyUrl",
        icon: Copy,
        run: ({ remote }) => copyText(maskUrl(remote.urls[0] ?? "")),
      },
      {
        id: "remotes.remove",
        group: "danger",
        title: "remotes:menu.remove",
        icon: Trash2,
        shortcut: "delete",
        run: ({ repoId, remote }) => remove(repoId, remote),
      },
    ],
    branch: [
      {
        id: "remotes.pushBranch",
        group: "git",
        order: 10,
        title: "remotes:menu.push",
        icon: ArrowUpFromLine,
        when: ({ branch }) => branch.remote === null,
        run: ({ repoId, branch }) =>
          openPush(repoId, [{ fullName: branch.fullName, name: branch.name, branch }]),
      },
      {
        id: "remotes.pushHere",
        group: "git",
        order: 11,
        title: "remotes:menu.pushHere",
        icon: ArrowUpFromLine,
        when: ({ branch }) => branch.remote !== null,
        run: ({ repoId, branch }) => openPush(repoId, undefined, branch),
      },
      {
        id: "remotes.pullFrom",
        group: "git",
        order: 12,
        title: "remotes:menu.pull",
        icon: ArrowDownToLine,
        when: ({ branch }) => branch.remote !== null,
        run: ({ repoId, branch }) => openPull(repoId, branch),
      },
    ],
    branches: [
      {
        id: "remotes.pushBranches",
        group: "git",
        order: 10,
        title: ({ branches }) => ({ key: "remotes:menu.pushAll", values: { count: branches.length } }),
        icon: ArrowUpFromLine,
        when: ({ branches }) => branches.every((branch) => branch.remote === null),
        run: ({ repoId, branches }) =>
          openPush(
            repoId,
            branches.map((branch) => ({ fullName: branch.fullName, name: branch.name, branch })),
          ),
      },
    ],
  },
  dropActions: [
    defineDropAction({
      id: "remotes.dropPush",
      source: "branch",
      target: "branch",
      order: 3,
      modes: ["visual"],
      title: "remotes:drop.push",
      values: (source, target) => ({ source: source.branch.name, target: target.branch.name }),
      icon: ArrowUpFromLine,
      when: ({ branch }, { branch: to }) => branch.remote === null && to.remote !== null,
      run: ({ repoId, branch }, { branch: to }) =>
        openPush(repoId, [{ fullName: branch.fullName, name: branch.name, branch }], to),
    }),
  ],
});
