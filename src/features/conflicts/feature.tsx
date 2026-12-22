import { ArrowDown, ArrowUp, Check, GitCompareArrows, Redo2, TriangleAlert, Undo2 } from "lucide-react";
import { lazy } from "react";
import {
  type CommandContribution,
  defineFeature,
  navigate,
  type OperationBannerContribution,
  type RepoContext,
} from "@/extensions";
import { redoOperation, undoOperation } from "@/extensions/undo";
import { selectFile, viewId } from "./actions";
import { LooseConflictsBanner, OperationBanner } from "./banner/OperationBanner";
import { ConflictsBadge } from "./ConflictsBadge";
import { bindings } from "./editor/shortcuts";
import type { SimpleChoice } from "./model/regions";
import { type ActiveEditor, getActiveEditor } from "./store";

const hasEditor = ({ repo }: RepoContext) => getActiveEditor(repo.id) !== null;
const withEditor =
  (run: (editor: ActiveEditor) => void) =>
  ({ repo }: RepoContext) => {
    const editor = getActiveEditor(repo.id);
    if (editor) run(editor);
  };

const choices: SimpleChoice[] = ["ours", "theirs", "oursThenTheirs", "theirsThenOurs", "base", "neither"];

const choiceCommands = choices.map(
  (choice): CommandContribution => ({
    id: `conflicts.choose.${choice}`,
    scope: "repo",
    view: viewId,
    title: `conflicts:command.${choice}`,
    shortcut: bindings[choice],
    when: (ctx) =>
      hasEditor(ctx) && (choice !== "base" || (getActiveEditor(ctx.repo.id)?.hasBase() ?? false)),
    run: withEditor((editor) => editor.choose(choice)),
  }),
);

const operationBanners = (["merge", "rebase", "cherryPick", "revert", "applyMailbox"] as const).map(
  (kind): OperationBannerContribution => ({ kind, component: OperationBanner }),
);

/** Files in conflict: understanding them, resolving them, and finishing the operation that caused them. */
export default defineFeature({
  id: "conflicts",
  views: [
    {
      id: viewId,
      title: "conflicts:title",
      description: "conflicts:description",
      icon: GitCompareArrows,
      nav: "main",
      order: 15,
      badge: ConflictsBadge,
      // Stays while it is on screen, to say that everything is resolved.
      when: ({ repo, viewId: current }) =>
        repo.conflicts > 0 ||
        (repo.operation !== null && repo.operation.kind !== "bisect") ||
        current === viewId,
      component: lazy(() => import("./ConflictsView")),
    },
  ],
  commands: [
    {
      id: "conflicts.open",
      scope: "repo",
      title: "conflicts:resolve",
      keywords: ["merge", "conflict", "fusion", "conflit"],
      icon: TriangleAlert,
      when: ({ repo }) => repo.conflicts > 0,
      run: ({ repo }) => navigate(viewId, {}, repo.id),
    },
    {
      id: "conflicts.next",
      scope: "repo",
      view: viewId,
      title: "conflicts:step.next",
      icon: ArrowDown,
      shortcut: bindings.next,
      when: hasEditor,
      run: withEditor((editor) => editor.move(1)),
    },
    {
      id: "conflicts.previous",
      scope: "repo",
      view: viewId,
      title: "conflicts:step.previous",
      icon: ArrowUp,
      shortcut: bindings.previous,
      when: hasEditor,
      run: withEditor((editor) => editor.move(-1)),
    },
    ...choiceCommands,
    {
      id: "conflicts.finish",
      scope: "repo",
      view: viewId,
      title: "conflicts:finish.action",
      icon: Check,
      shortcut: bindings.finish,
      when: hasEditor,
      run: withEditor((editor) => editor.finish()),
    },
    // In this view the usual keys take back a choice first, and only then an operation of git.
    {
      id: "conflicts.undo",
      scope: "repo",
      view: viewId,
      title: "conflicts:undo",
      icon: Undo2,
      shortcut: "mod+z",
      run: ({ repo }) => {
        if (!getActiveEditor(repo.id)?.undo()) return undoOperation(repo.id);
      },
    },
    {
      id: "conflicts.redo",
      scope: "repo",
      view: viewId,
      title: "conflicts:redo",
      icon: Redo2,
      shortcut: "mod+shift+z",
      run: ({ repo }) => {
        if (!getActiveEditor(repo.id)?.redo()) return redoOperation(repo.id);
      },
    },
  ],
  menus: {
    file: [
      {
        id: "conflicts.resolve",
        group: "open",
        order: 10,
        title: "conflicts:resolve",
        icon: TriangleAlert,
        when: ({ area }, ctx) => area === "conflicted" && ctx.viewId !== viewId,
        run: ({ repoId, files }) => {
          selectFile(repoId, files[0]?.path ?? null);
          navigate(viewId, {}, repoId);
        },
      },
    ],
  },
  operationBanners,
  banners: [{ id: "conflicts.loose", order: 10, component: LooseConflictsBanner }],
});
