import { useMemo } from "react";
import type { CiRun } from "@/bindings/forge/CiRun";
import { activePolling, CiIcon, isActive, useCommitStatus, useHosted } from "@/components/forge";
import type { Targets } from "@/extensions";
import { listRuns, usePlace } from "@/ipc/forge";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { statesOf } from "./model";

const noRuns: CiRun[] = [];

/** One request tells the state of the recent commits, instead of one for each row. */
function useRecentStates(repoId: RepoId, enabled: boolean) {
  const { data } = usePlace(
    useHosted(repoId),
    ["ci", "recent"],
    async (place) =>
      (await listRuns(place, { branch: null, sha: null, cursor: null, perPage: 100 })).items,
    {
      enabled,
      refetchInterval: ({ state }) =>
        state.data?.some((run) => isActive(run.state)) ? activePolling : false,
    },
  );
  return useMemo(() => statesOf(data ?? noRuns), [data]);
}

const useHasAccounts = () => useSettings((state) => state.forge.accounts.length > 0);

function Known({ repoId, sha }: { repoId: RepoId; sha: string }) {
  const state = useRecentStates(repoId, true).get(sha);
  return state ? <CiIcon state={state} className="ml-2 size-3.5" /> : null;
}

/** Also sees what other services report on the commit, for the few rows that matter. */
function Asked({ repoId, sha }: { repoId: RepoId; sha: string }) {
  const { data } = useCommitStatus(useHosted(repoId), sha);
  if (data?.state) return <CiIcon state={data.state} className="ml-2 size-3.5" />;
  return <Known repoId={repoId} sha={sha} />;
}

export function CommitStatus({ target: { repoId, commits } }: { target: Targets["commit"] }) {
  const [commit] = commits;
  return useHasAccounts() && commit ? <Known repoId={repoId} sha={commit.sha} /> : null;
}

export function BranchStatus({ target: { repoId, branch } }: { target: Targets["branch"] }) {
  if (!useHasAccounts()) return null;
  const Mark = branch.current || branch.isDefault ? Asked : Known;
  return <Mark repoId={repoId} sha={branch.sha} />;
}
