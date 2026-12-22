import { Binary, Check, CircleHelp, Square, X } from "lucide-react";
import { lazy } from "react";
import {
  type CommandContribution,
  defineFeature,
  type MenuContribution,
  navigate,
  type Targets,
} from "@/extensions";
import type { RepoId } from "@/ipc/types";
import { viewId } from "./store";

// The dialogs of the actions are only loaded when one is used.
const actions = () => import("./actions");

const isSearching = (ctx: { repo: { operation: { kind: string } | null } | null }) =>
  ctx.repo?.operation?.kind === "bisect";

const openWith = (repoId: RepoId, params: Record<string, string>) => navigate(viewId, params, repoId);

const verdicts = [
  { verdict: "good", icon: Check },
  { verdict: "bad", icon: X },
  { verdict: "skip", icon: CircleHelp },
] as const;

const commands: CommandContribution[] = [
  {
    id: "bisect.open",
    scope: "repo",
    title: "bisect:command.open",
    keywords: ["bisect", "regression", "bug", "introduced", "dichotomie"],
    icon: Binary,
    run: ({ repo }) => navigate(viewId, {}, repo.id),
  },
  ...verdicts.map(
    ({ verdict, icon }): CommandContribution => ({
      id: `bisect.${verdict}`,
      scope: "repo",
      title: `bisect:command.${verdict}`,
      icon,
      when: isSearching,
      run: async ({ repo }) => (await actions()).mark(repo.id, verdict),
    }),
  ),
  {
    id: "bisect.stop",
    scope: "repo",
    title: "bisect:command.stop",
    icon: Square,
    when: isSearching,
    run: async ({ repo }) => (await actions()).stopSearch(repo.id, null),
  },
];

const single = ({ commits }: Targets["commit"]) => (commits.length === 1 ? commits[0]?.sha : undefined);

const commitEntries: MenuContribution<"commit">[] = [
  ...(["bad", "good"] as const).map(
    (end): MenuContribution<"commit"> => ({
      id: `bisect.from.${end}`,
      group: "git",
      order: 80,
      title: `bisect:menu.from.${end}`,
      icon: Binary,
      when: (target, ctx) => single(target) !== undefined && !isSearching(ctx),
      run: (target) => openWith(target.repoId, { [end]: single(target) ?? "" }),
    }),
  ),
  ...verdicts.map(
    ({ verdict, icon }): MenuContribution<"commit"> => ({
      id: `bisect.mark.${verdict}`,
      group: "git",
      order: 80,
      title: `bisect:menu.mark.${verdict}`,
      icon,
      when: (_, ctx) => isSearching(ctx),
      run: async ({ repoId, commits }) =>
        (await actions()).mark(
          repoId,
          verdict,
          commits.map((commit) => commit.sha),
        ),
    }),
  ),
];

/** Finding, by halving the history, the commit that introduced a problem. */
export default defineFeature({
  id: "bisect",
  views: [{ id: viewId, component: lazy(() => import("./BisectView")) }],
  operationBanners: [{ kind: "bisect", component: lazy(() => import("./Banner")) }],
  commands,
  menus: { commit: commitEntries },
});
