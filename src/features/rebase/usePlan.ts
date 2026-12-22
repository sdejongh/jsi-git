import { useMemo } from "react";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import { useBranches } from "@/ipc/branch";
import { useFilesOfCommits } from "@/ipc/rebase";
import { useStatus } from "@/ipc/status";
import type { RepoId } from "@/ipc/types";
import { checkPlan } from "@/sequencer/checks";
import type { Commits, PlanItem } from "@/sequencer/plan";
import { usePublished } from "@/sequencer/published";
import { simulate } from "@/sequencer/simulate";

/** Reading the files of more commits than that would make the user wait for a hint. */
const maxRead = 60;

interface Plan {
  items: readonly PlanItem[];
  initial: readonly PlanItem[];
  commits: Commits;
  head: string | null;
  base: string | null;
  onto: string | null;
  options: RebaseOptions;
  /** A rebase in progress: what was published or changed before it no longer matters. */
  isContinuing?: boolean;
}

/** Options that make new commits even where nothing changes. */
const isForced = ({ signoff, force, committerDateIsAuthorDate, resetAuthorDate, signing }: RebaseOptions) =>
  Boolean(signoff || force || committerDateIsAuthorDate || resetAuthorDate || signing);

/** What a plan makes, and what should be known about it, from what the repository says now. */
export function usePlan(repoId: RepoId, plan: Plan) {
  const { items, initial, commits, head, base, onto, options, isContinuing = false } = plan;
  const oids = useMemo(() => [...commits.keys()], [commits]);
  const files = useFilesOfCommits(repoId, oids.length <= maxRead ? oids : []);
  const published = usePublished(repoId, isContinuing ? null : head, base, oids);
  const allBranches = useBranches(repoId).data;
  const status = useStatus(repoId).data;
  const localChanges = isContinuing
    ? 0
    : (status?.files.filter(({ kind }) => kind !== "untracked").length ?? 0);

  const result = useMemo(
    () => simulate(items, commits, { onto, isForced: isForced(options) }),
    [items, commits, onto, options],
  );
  const branches = useMemo(
    () =>
      isContinuing
        ? []
        : allBranches
            ?.filter(({ remote, current }) => remote === null && !current)
            .map(({ name, sha }) => ({ name, oid: sha })),
    [allBranches, isContinuing],
  );
  const problems = useMemo(
    () =>
      checkPlan(items, {
        commits,
        result,
        published: published.data,
        branches,
        files,
        initial,
        localChanges,
        isStashing: options.autostash,
        isContinuing,
      }),
    [
      items,
      commits,
      result,
      published.data,
      branches,
      files,
      initial,
      localChanges,
      options.autostash,
      isContinuing,
    ],
  );
  const isChecking = published.isLoading || (oids.length > 0 && oids.length <= maxRead && !files);
  return { result, problems, published: published.data, isChecking };
}
