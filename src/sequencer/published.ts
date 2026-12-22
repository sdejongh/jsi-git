/** Which commits other people may already have. */

import { listBranches, toBranches } from "@/ipc/branch";
import { getLogPage } from "@/ipc/history";
import { useRepoQuery } from "@/ipc/queries";
import type { Branch, RepoId } from "@/ipc/types";

/** A command line has a limit: beyond this, only the branches that moved last are looked at. */
const maxRemotes = 200;

function remotesOf(branches: readonly Branch[]): string[] {
  const upstream = branches.find(({ current }) => current)?.upstream;
  const rank = ({ name, isDefault }: Branch) => (name === upstream ? 2 : isDefault ? 1 : 0);
  return branches
    .filter(({ remote }) => remote !== null)
    .sort((a, b) => rank(b) - rank(a) || b.tip.time - a.tip.time)
    .slice(0, maxRemotes)
    .map(({ fullName }) => fullName);
}

/** Those of `oids`, all between `base` and `head`, that a remote branch has. */
export async function findPublished(
  repoId: RepoId,
  head: string,
  base: string | null,
  oids: readonly string[],
): Promise<Set<string>> {
  const remotes = remotesOf(toBranches(await listBranches(repoId)));
  if (remotes.length === 0 || oids.length === 0) return new Set();
  const exclude = base === null ? remotes : [...remotes, base];
  const scope = { type: "revisions" as const, include: [head], exclude };
  const { rows } = await getLogPage(repoId, { scope }, null, Math.max(oids.length, 1));
  const own = new Set(rows.map(({ commit }) => commit.oid));
  return new Set(oids.filter((oid) => !own.has(oid)));
}

export const usePublished = (
  repoId: RepoId,
  head: string | null,
  base: string | null,
  oids: readonly string[],
) =>
  useRepoQuery(
    repoId,
    "refs",
    ["published", head, base, oids.length],
    () => findPublished(repoId, head as string, base, oids),
    { enabled: head !== null },
  );
