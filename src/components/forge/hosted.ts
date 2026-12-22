import { useMemo } from "react";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import type { HostedRemote } from "@/bindings/HostedRemote";
import { type Place, useAccounts, useHostedRemotes } from "@/ipc/forge";
import type { RepoId } from "@/ipc/types";
import { useViewPreference } from "@/stores/settings";

/** A repository of this computer, with the one it follows on a platform. */
export interface Hosted extends Place {
  repoId: RepoId;
  /** Name of the remote. */
  remote: string;
  host: string;
  account: ForgeAccountInfo;
}

export type Hosting =
  | { type: "loading" }
  | { type: "error"; error: unknown; retry: () => void }
  /** No remote, or only folders. */
  | { type: "noRemote" }
  /** Remotes on servers that no account serves. */
  | { type: "noAccount"; remotes: HostedRemote[] }
  | { type: "ready"; hosted: Hosted; choices: Hosted[] };

/** People work with the pull requests of the original repository more than with those of their copy. */
const rank = (remote: string) => ["origin", "upstream"].indexOf(remote);

export function choicesOf(
  repoId: RepoId,
  remotes: readonly HostedRemote[],
  accounts: readonly ForgeAccountInfo[],
): Hosted[] {
  return [...remotes]
    .sort((a, b) => rank(b.remote) - rank(a.remote))
    .flatMap(({ remote, host, repo, accounts: ids }) =>
      ids.flatMap((id) => {
        const account = accounts.find((item) => item.id === id);
        return account && repo && host ? [{ repoId, remote, host, account, accountId: id, repo }] : [];
      }),
    );
}

export const keyOfHosted = ({ remote, accountId }: Hosted) => `${accountId}/${remote}`;

type Choice = Record<RepoId, string>;
const noChoice: Choice = {};

/** Which repository of a platform a repository follows, and through which account. No network. */
export function useHosting(repoId: RepoId): Hosting {
  const accounts = useAccounts();
  const remotes = useHostedRemotes(repoId);
  const [chosen] = useViewPreference<Choice>("forge.choice", noChoice);
  const wanted = chosen[repoId];
  return useMemo<Hosting>(() => {
    const failed = accounts.error ?? remotes.error;
    if (failed)
      return {
        type: "error",
        error: failed,
        retry: () => {
          void accounts.refetch();
          void remotes.refetch();
        },
      };
    if (!accounts.data || !remotes.data) return { type: "loading" };
    const onServers = remotes.data.filter(({ host }) => host !== null);
    if (onServers.length === 0) return { type: "noRemote" };
    const choices = choicesOf(repoId, onServers, accounts.data);
    const hosted = choices.find((item) => keyOfHosted(item) === wanted) ?? choices[0];
    return hosted ? { type: "ready", hosted, choices } : { type: "noAccount", remotes: onServers };
  }, [accounts, remotes, repoId, wanted]);
}

/** For what is only shown when it is known, such as a mark on a commit. */
export function useHosted(repoId: RepoId): Hosted | null {
  const hosting = useHosting(repoId);
  return hosting.type === "ready" ? hosting.hosted : null;
}

export function useChooseHosted(): (hosted: Hosted) => void {
  const [chosen, setChosen] = useViewPreference<Choice>("forge.choice", noChoice);
  return (hosted) => setChosen({ ...chosen, [hosted.repoId]: keyOfHosted(hosted) });
}
