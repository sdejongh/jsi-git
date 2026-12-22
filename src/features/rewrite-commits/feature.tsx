import { ArrowUpDown, CirclePause, FoldVertical, PenLine, Trash2, WandSparkles } from "lucide-react";
import { type CommitTarget, defineDropAction, defineFeature, type RepoCommand } from "@/extensions";
import { isAutomatic } from "@/sequencer/plan";
import { autosquash, canRewrite, combine, drop, edit, move, moveAfter, reword } from "./actions";

type Target = { repoId: string; commits: CommitTarget[] };
const only = ({ commits }: Target) => commits.length === 1;
const isMerge = ({ commits }: Target) => commits.some(({ parents }) => parents.length > 1);
const isPlain = (target: Target) => canRewrite(target.repoId) && !isMerge(target);

/** For the last commit of the branch, from the palette. */
const onHead = (
  id: string,
  title: RepoCommand["title"],
  icon: RepoCommand["icon"],
  keywords: string[],
  run: (repoId: string, commit: CommitTarget) => unknown,
): RepoCommand => ({
  id,
  scope: "repo",
  title,
  icon,
  keywords,
  when: ({ repo }) => canRewrite(repo.id),
  run: async ({ repo }) => {
    const { getCommit } = await import("@/ipc/history");
    const { commit } = await getCommit(repo.id, "HEAD");
    await run(repo.id, { sha: commit.oid, subject: commit.subject, parents: commit.parents });
  },
});

/** Changes to commits straight from the history: message, order, contents, or leaving them out. */
export default defineFeature({
  id: "rewrite-commits",
  commands: [
    onHead(
      "rewrite-commits.rewordLast",
      "rewrite-commits:command.rewordLast",
      PenLine,
      ["amend", "message", "reword", "reformuler"],
      reword,
    ),
    onHead(
      "rewrite-commits.combineLast",
      "rewrite-commits:command.combineLast",
      FoldVertical,
      ["squash", "fixup", "combiner"],
      (repoId, commit) => combine(repoId, [commit]),
    ),
    {
      id: "rewrite-commits.autosquash",
      scope: "repo",
      title: "rewrite-commits:command.autosquash",
      keywords: ["fixup", "squash", "autosquash"],
      icon: WandSparkles,
      when: ({ repo }) => canRewrite(repo.id),
      run: ({ repo }) => autosquash(repo.id),
    },
  ],
  menus: {
    commit: [
      {
        id: "rewrite-commits.reword",
        group: "edit",
        order: 10,
        title: "rewrite-commits:menu.reword",
        icon: PenLine,
        when: (target) => only(target) && canRewrite(target.repoId),
        run: ({ repoId, commits }) => reword(repoId, commits[0] as CommitTarget),
      },
      {
        id: "rewrite-commits.combine",
        group: "edit",
        order: 20,
        title: ({ commits }) =>
          commits.length === 1
            ? { key: "rewrite-commits:menu.combineOne" }
            : { key: "rewrite-commits:menu.combine", values: { count: commits.length } },
        icon: FoldVertical,
        when: isPlain,
        run: ({ repoId, commits }) => combine(repoId, commits),
      },
      {
        id: "rewrite-commits.autosquash",
        group: "edit",
        order: 25,
        title: "rewrite-commits:menu.autosquash",
        icon: WandSparkles,
        when: ({ repoId, commits }) =>
          canRewrite(repoId) && commits.some(({ subject }) => isAutomatic(subject)),
        run: ({ repoId }) => autosquash(repoId),
      },
      {
        id: "rewrite-commits.move",
        group: "edit",
        order: 30,
        title: ({ commits }) => ({ key: "rewrite-commits:menu.move", values: { count: commits.length } }),
        icon: ArrowUpDown,
        when: isPlain,
        run: ({ repoId, commits }) => move(repoId, commits),
      },
      {
        id: "rewrite-commits.edit",
        group: "edit",
        order: 40,
        title: "rewrite-commits:menu.edit",
        icon: CirclePause,
        when: (target) => only(target) && isPlain(target),
        run: ({ repoId, commits }) => edit(repoId, commits[0] as CommitTarget),
      },
      {
        id: "rewrite-commits.drop",
        group: "danger",
        order: 10,
        title: ({ commits }) => ({ key: "rewrite-commits:menu.drop", values: { count: commits.length } }),
        icon: Trash2,
        when: ({ repoId }) => canRewrite(repoId),
        run: ({ repoId, commits }) => drop(repoId, commits),
      },
    ],
  },
  dropActions: [
    defineDropAction({
      id: "rewrite-commits.moveAfter",
      source: "commit",
      target: "commit",
      title: "rewrite-commits:menu.moveAfter",
      values: (_, { commits }) => ({ subject: commits[0]?.subject ?? "" }),
      icon: ArrowUpDown,
      when: (source, target) =>
        source.repoId === target.repoId &&
        isPlain(source) &&
        source.commits[0]?.sha !== target.commits[0]?.sha,
      run: ({ repoId, commits }, target) => moveAfter(repoId, commits, target.commits[0] as CommitTarget),
    }),
  ],
});
