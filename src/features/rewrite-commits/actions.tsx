/** Changing commits straight from the history. Each action is a small plan of a rebase, which it says. */
import i18n from "i18next";
import { chooseAction, openDialog, toast } from "@/components";
import { type CommitTarget, reportError } from "@/extensions";
import { getCommit, getLogPage } from "@/ipc/history";
import { getRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { type Draft, loadPlan, planOptions, targetFrom } from "@/sequencer/draft";
import {
  headIndex,
  isAutomatic,
  joinMessages,
  meldTogether,
  moveTo,
  oidOf,
  type PlanItem,
  setAction,
  setMessage,
} from "@/sequencer/plan";
import { findPublished } from "@/sequencer/published";
import { runPlan } from "@/sequencer/run";
import { simulate } from "@/sequencer/simulate";
import { MessageDialog } from "./MessageDialog";
import { MoveDialog } from "./MoveDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`rewrite-commits:${key}`, values);

/** A repository where the commits of the current branch can be changed now. */
export const canRewrite = (repoId: RepoId) => {
  const repo = getRepository(repoId);
  return repo !== null && repo.headSha !== null && repo.operation === null && repo.conflicts === 0;
};

const holds = (draft: Draft, commits: readonly CommitTarget[]) => {
  const known = new Set(draft.items.map(oidOf));
  return commits.every(({ sha }) => known.has(sha));
};

function sayNotInBranch(repoId: RepoId, count: number): null {
  toast({
    title: text("notInBranch.title", { count, branch: getRepository(repoId)?.branch ?? "HEAD" }),
    description: text("notInBranch.help"),
  });
  return null;
}

/**
 * The plan of the current branch from the oldest of these commits, or from the one before it. Null, said to
 * the user, when one of them is not in the branch.
 */
async function planFrom(
  repoId: RepoId,
  commits: readonly CommitTarget[],
  withPrevious = false,
): Promise<Draft | null> {
  const oldest = commits.at(-1);
  if (!oldest) return null;
  let target = targetFrom(oldest.parents);
  const [parent] = oldest.parents;
  if (withPrevious && parent !== undefined) {
    target = targetFrom((await getCommit(repoId, parent)).commit.parents);
  }
  const draft = await loadPlan(repoId, target);
  return holds(draft, commits) ? draft : sayNotInBranch(repoId, commits.length);
}

const idsOf = (draft: Draft, commits: readonly CommitTarget[]) => {
  const oids = new Set(commits.map(({ sha }) => sha));
  return draft.items.flatMap((item) => (oids.has(oidOf(item) ?? "") ? [item.id] : []));
};

/** The commits these steps replace that a server already has. */
async function publishedIn(repoId: RepoId, draft: Draft, items: readonly PlanItem[]): Promise<number> {
  const { commits } = simulate(items, draft.commits, { onto: draft.onto });
  const kept = new Set(commits.flatMap(({ isUnchanged, sources }) => (isUnchanged ? sources : [])));
  const replaced = [...draft.commits.keys()].filter((oid) => !kept.has(oid));
  const published = await findPublished(repoId, draft.head, draft.base, [...draft.commits.keys()]);
  return replaced.filter((oid) => published.has(oid)).length;
}

/** Runs the steps at once, unless other people may have the commits: that is worth a question. */
async function runSteps(
  repoId: RepoId,
  draft: Draft,
  items: readonly PlanItem[],
  title: string,
  done: string,
  isAsked = false,
): Promise<void> {
  const count = isAsked ? 0 : await publishedIn(repoId, draft, items);
  if (count > 0) {
    const choice = await chooseAction({
      title: i18n.t("sequencer:published.title", { count }),
      description: i18n.t("sequencer:published.help", { count }),
      choices: [
        {
          value: "rewrite",
          label: i18n.t("sequencer:published.confirm"),
          help: i18n.t("sequencer:published.confirmHelp"),
        },
      ],
    });
    if (!choice) return;
  }
  const { target, options, head, base, onto, commits } = draft;
  await runPlan({ repoId, target, options, head, base, onto, items, commits, title, done });
}

/** Reports what fails before anything runs, such as reading the plan. */
const safely =
  <A extends unknown[]>(run: (repoId: RepoId, ...args: A) => Promise<void>) =>
  async (repoId: RepoId, ...args: A): Promise<void> => {
    try {
      await run(repoId, ...args);
    } catch (error) {
      reportError(error, repoId);
    }
  };

/* ---------------------------------------------------------------- actions */

export const reword = safely(async (repoId, commit: CommitTarget) => {
  const draft = await planFrom(repoId, [commit]);
  const [id] = draft ? idsOf(draft, [commit]) : [];
  if (!draft || id === undefined) return;
  const original = draft.commits.get(commit.sha)?.message ?? "";
  const reworded = (message: string) => setMessage(draft.items, id, message);
  const message = await openDialog<string>(
    <MessageDialog
      title={text("reword.title")}
      initial={original}
      confirmLabel={text("reword.confirm")}
      published={await publishedIn(repoId, draft, reworded(`${original}.`))}
      draft={draft}
      followers={draft.commits.size - 1}
    />,
  );
  if (message === undefined || message.trim() === original.trim()) return;
  await runSteps(repoId, draft, reworded(message), text("reword.running"), text("reword.done"), true);
});

/** Several commits become one. With a single one, it joins the commit before it. */
export const combine = safely(async (repoId, selected: readonly CommitTarget[]) => {
  const isSingle = selected.length === 1;
  const draft = await planFrom(repoId, selected, isSingle);
  if (!draft) return;
  let ids = idsOf(draft, selected);
  if (isSingle) {
    const at = draft.items.findIndex((item) => item.id === ids[0]);
    const receiver = draft.items[headIndex(draft.items, at - 1)];
    if (!receiver) {
      toast({ title: text("combine.nothingBefore") });
      return;
    }
    ids = [receiver.id, ...ids];
  }
  const chosen = draft.items.filter((item) => ids.includes(item.id));
  const messages = chosen.map((item) => draft.commits.get(oidOf(item) ?? "")?.message ?? "");
  const [first = "", ...others] = messages;
  const items = meldTogether(draft.items, ids, "squash", draft.commits);
  if (items.every((item, i) => item === draft.items[i])) {
    toast({ title: text("combine.merge") });
    return;
  }
  // Already side by side, unless something else stood between them.
  const positions = chosen.map((item) => draft.items.indexOf(item));
  const isApart = positions.some((position, i) => i > 0 && position !== (positions[i - 1] ?? 0) + 1);
  const message = await openDialog<string>(
    <MessageDialog
      title={text("combine.title", { count: chosen.length })}
      initial={others.reduce(joinMessages, first)}
      alternatives={messages}
      confirmLabel={text("combine.confirm", { count: chosen.length })}
      published={await publishedIn(repoId, draft, items)}
      note={isApart ? text("combine.apart") : undefined}
      draft={draft}
      followers={draft.commits.size - chosen.length}
    />,
  );
  if (message === undefined) return;
  const receiver = chosen[0]?.id ?? "";
  await runSteps(
    repoId,
    draft,
    setMessage(items, receiver, message),
    text("combine.running"),
    text("combine.done", { count: chosen.length }),
    true,
  );
});

export const drop = safely(async (repoId, commits: readonly CommitTarget[]) => {
  const draft = await planFrom(repoId, commits);
  if (!draft) return;
  const count = commits.length;
  const items = setAction(draft.items, idsOf(draft, commits), "drop", draft.commits);
  await runSteps(repoId, draft, items, text("drop.running", { count }), text("drop.done", { count }));
});

export const edit = safely(async (repoId, commit: CommitTarget) => {
  const draft = await planFrom(repoId, [commit]);
  if (!draft) return;
  const items = setAction(draft.items, idsOf(draft, [commit]), "edit", draft.commits);
  await runSteps(repoId, draft, items, text("edit.running"), text("edit.done"));
});

/** Puts commits right after another one, or before all with null. */
async function place(
  repoId: RepoId,
  draft: Draft,
  commits: readonly CommitTarget[],
  after: string | null,
): Promise<void> {
  const at = draft.items.findIndex((item) => after !== null && oidOf(item) === after);
  const first = draft.items.find((item) => oidOf(item) !== null);
  const beforeId = after === null ? (first?.id ?? null) : (draft.items[at + 1]?.id ?? null);
  const items = moveTo(draft.items, idsOf(draft, commits), beforeId);
  if (items.every((item, i) => item.id === draft.items[i]?.id)) {
    toast({ title: text("move.same") });
    return;
  }
  const count = commits.length;
  await runSteps(repoId, draft, items, text("move.running", { count }), text("move.done", { count }));
}

export const moveAfter = safely(async (repoId, commits: readonly CommitTarget[], after: CommitTarget) => {
  const all = [...commits, after];
  // Everything between the two places is applied again, so the plan starts at the older one.
  for (const start of [after, commits.at(-1)]) {
    if (!start) continue;
    const draft = await loadPlan(repoId, targetFrom(start.parents));
    if (holds(draft, all)) return place(repoId, draft, commits, after.sha);
  }
  sayNotInBranch(repoId, all.length);
});

export const move = safely(async (repoId, commits: readonly CommitTarget[]) => {
  // Some room below, to move towards older commits too.
  const { rows } = await getLogPage(
    repoId,
    {
      scope: { type: "revisions", include: [commits.at(-1)?.sha ?? "HEAD"], exclude: [] },
      filter: { firstParent: true },
    },
    null,
    20,
  );
  const older = rows.map(({ commit }) => commit);
  const merge = older.findIndex(({ parents }, i) => i > 0 && parents.length > 1);
  const start = (merge === -1 ? older : older.slice(0, merge)).at(-1);
  const last = commits.at(-1);
  if (!start || !last) return;
  const draft = await loadPlan(repoId, targetFrom(start.parents));
  if (!holds(draft, commits)) {
    sayNotInBranch(repoId, commits.length);
    return;
  }
  const after = await openDialog<{ after: string | null }>(<MoveDialog draft={draft} commits={commits} />);
  if (after) await place(repoId, draft, commits, after.after);
});

/** Puts the corrections that wait into the commits they complete. */
export const autosquash = safely(async (repoId) => {
  const { rows } = await getLogPage(repoId, { scope: { type: "head" } }, null, 500);
  const commits = rows.map(({ commit }) => commit);
  const pending = commits.filter(({ subject }) => isAutomatic(subject));
  if (pending.length === 0) {
    toast({ title: text("autosquash.none"), description: text("autosquash.noneHelp") });
    return;
  }
  const last = Math.max(
    ...pending.map((correction) => {
      const target = correction.subject.replace(/^(?:(?:fixup|squash|amend)! )+/, "");
      const from = commits.indexOf(correction);
      return commits.findIndex(
        ({ oid, subject }, i) => i > from && (subject === target || oid.startsWith(target)),
      );
    }),
  );
  const oldest = commits[last];
  if (!oldest) {
    toast({ title: text("autosquash.lost"), description: text("autosquash.lostHelp") });
    return;
  }
  const draft = await loadPlan(repoId, targetFrom(oldest.parents), { ...planOptions, autosquash: true });
  const count = pending.length;
  await runSteps(repoId, draft, draft.items, text("autosquash.running"), text("autosquash.done", { count }));
});
