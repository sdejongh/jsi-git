import { CloudOff, Copy, MoveRight, Tag as TagIcon, Trash2, Upload } from "lucide-react";
import { lazy } from "react";
import { defineFeature } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { deleteEverywhere, deleteOnRemote, deleteTags, openCreate, openMove, openPush } from "./actions";

/** Names for commits that matter, such as versions. */
export default defineFeature({
  id: "tags",
  views: [
    {
      id: "tags",
      list: lazy(() => import("./TagList")),
      detail: lazy(() => import("./TagDetail")),
    },
  ],
  commands: [
    {
      id: "tag.create",
      scope: "repo",
      title: "tags:create.title",
      keywords: ["tag", "version", "release", "étiquette"],
      icon: TagIcon,
      when: ({ repo }) => repo.headSha !== null,
      run: ({ repo }) => openCreate(repo.id),
    },
    {
      id: "tag.push",
      scope: "repo",
      title: "tags:push.open",
      keywords: ["tag", "push"],
      icon: Upload,
      run: ({ repo }) => openPush(repo.id),
    },
  ],
  shortcutNotes: [
    { id: "tags.show", binding: "enter", title: "tags:shortcut.show" },
    { id: "tags.delete", binding: "delete", title: "tags:shortcut.delete" },
  ],
  menus: {
    tag: [
      {
        id: "tags.move",
        group: "edit",
        order: 1,
        title: "tags:menu.move",
        icon: MoveRight,
        run: ({ repoId, tag }) => openMove(repoId, tag),
      },
      {
        id: "tags.push",
        group: "git",
        order: 1,
        title: "tags:menu.push",
        icon: Upload,
        run: ({ repoId, tag }) => openPush(repoId, [tag]),
      },
      {
        id: "tags.copy",
        group: "copy",
        title: "tags:menu.copy",
        icon: Copy,
        run: ({ tag }) => copyText(tag.name),
      },
      {
        id: "tags.delete",
        group: "danger",
        order: 1,
        title: "tags:menu.delete",
        icon: Trash2,
        shortcut: "delete",
        run: ({ repoId, tag }) => deleteTags(repoId, [tag]),
      },
      {
        id: "tags.deleteRemote",
        group: "danger",
        order: 2,
        title: "tags:menu.deleteRemote",
        icon: CloudOff,
        run: async ({ repoId, tag }) => void (await deleteOnRemote(repoId, [tag])),
      },
      {
        id: "tags.deleteEverywhere",
        group: "danger",
        order: 3,
        title: "tags:menu.deleteEverywhere",
        icon: Trash2,
        run: ({ repoId, tag }) => deleteEverywhere(repoId, [tag]),
      },
    ],
    tags: [
      {
        id: "tags.pushAll",
        group: "git",
        title: ({ tags }) => ({ key: "tags:push.several", values: { count: tags.length } }),
        icon: Upload,
        run: ({ repoId, tags }) => openPush(repoId, tags),
      },
      {
        id: "tags.copyAll",
        group: "copy",
        title: "tags:menu.copyAll",
        icon: Copy,
        run: ({ tags }) => copyText(tags.map((tag) => tag.name).join("\n")),
      },
      {
        id: "tags.deleteAll",
        group: "danger",
        order: 1,
        title: ({ tags }) => ({ key: "tags:delete.confirm", values: { count: tags.length } }),
        icon: Trash2,
        shortcut: "delete",
        run: ({ repoId, tags }) => deleteTags(repoId, tags),
      },
      {
        id: "tags.deleteAllRemote",
        group: "danger",
        order: 2,
        title: "tags:menu.deleteRemote",
        icon: CloudOff,
        run: async ({ repoId, tags }) => void (await deleteOnRemote(repoId, tags)),
      },
    ],
    commit: [
      {
        id: "tags.createAt",
        group: "edit",
        order: 2,
        title: "tags:menu.createAt",
        icon: TagIcon,
        when: ({ commits }) => commits.length === 1,
        run: ({ repoId, commits: [commit] }) => openCreate(repoId, commit?.sha),
      },
    ],
    branch: [
      {
        id: "tags.createAtBranch",
        group: "edit",
        order: 10,
        title: "tags:menu.createAt",
        icon: TagIcon,
        run: ({ repoId, branch }) => openCreate(repoId, branch.fullName),
      },
    ],
  },
});
