import i18n from "i18next";
import type { PullRequest } from "@/bindings/forge/PullRequest";
import type { PullRequestRange } from "@/bindings/PullRequestRange";
import { formatCommand, openDialog } from "@/components";
import { type Hosted, numberOf, runOnPlatform, wordsOf } from "@/components/forge";
import { runOperation, switchTo } from "@/extensions";
import { listBranches, toBranches } from "@/ipc/branch";
import { fetchPull, setPullOpen } from "@/ipc/forge";
import { fetchRemote } from "@/ipc/remote";
import type { RepoId } from "@/ipc/types";
import { CreatePullDialog } from "./CreatePullDialog";
import { localBranchName } from "./model";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`pulls:${key}`, values);

export const openCreate = (repoId: RepoId, branch?: string) =>
  openDialog<number>(<CreatePullDialog repoId={repoId} branch={branch} />);

/** Everything a text about a pull request may need. */
export const namesOf = ({ account }: Hosted, pull: PullRequest) => ({
  ...wordsOf(account.platform),
  number: numberOf(account.platform, pull.number),
  title: pull.title,
  source: pull.sourceBranch ?? "?",
  target: pull.targetBranch ?? "?",
});

/** Downloads the commits, without making any branch. */
export function downloadPull(
  { repoId, remote }: Hosted,
  pull: PullRequest,
  opId: string,
): Promise<PullRequestRange> {
  const { headRef, headSha, baseSha, targetBranch } = pull;
  if (!headSha || !targetBranch) throw new Error("The platform did not name the commits.");
  const source = {
    headRef,
    head: headSha,
    base: baseSha ?? `refs/remotes/${remote}/${targetBranch}`,
    targetBranch,
  };
  return fetchPull(repoId, remote, source, opId);
}

/** Goes to the branch of a pull request, to try it here. */
export async function checkOut(hosted: Hosted, pull: PullRequest): Promise<void> {
  const { repoId, remote } = hosted;
  const { number, sourceBranch, fromFork } = pull;
  const title = text("checkout.running", namesOf(hosted, pull));
  if (sourceBranch && !fromFork) {
    const fetched = await runOperation({
      repoId,
      title,
      command: formatCommand("fetch", remote),
      refresh: ["refs"],
      run: async (opId) => {
        await fetchRemote(repoId, opId, { remote });
        return toBranches(await listBranches(repoId));
      },
    });
    if (!fetched) return;
    const theirs = fetched.find((item) => item.remote === remote && item.shortName === sourceBranch);
    const mine = fetched.find((item) => item.remote === null && item.name === sourceBranch);
    if (mine && theirs && mine.upstream === theirs.name)
      return switchTo(repoId, { type: "branch", name: sourceBranch }, sourceBranch);
    if (theirs && !mine) {
      const target = { type: "newBranch", name: sourceBranch, start: theirs.fullName, track: true } as const;
      return switchTo(repoId, target, sourceBranch);
    }
    // The branch was deleted after the merge, or another branch here has its name.
  }
  const name = localBranchName(number, sourceBranch);
  const done = await runOperation({
    repoId,
    title,
    command: formatCommand("fetch", remote, pull.headRef),
    refresh: ["refs"],
    run: async (opId) => ({
      head: (await downloadPull(hosted, pull, opId)).head,
      existing: (await listBranches(repoId)).local.find((branch) => branch.name === name),
    }),
  });
  if (!done) return;
  await switchTo(
    repoId,
    done.existing ? { type: "branch", name } : { type: "newBranch", name, start: done.head, track: false },
    name,
  );
}

export function setOpen(hosted: Hosted, pull: PullRequest, open: boolean) {
  const names = namesOf(hosted, pull);
  return runOnPlatform({
    place: hosted,
    title: text(open ? "reopen.running" : "close.running", names),
    run: () => setPullOpen(hosted, pull.number, open),
    success: text(open ? "reopen.done" : "close.done", names),
    reads: [["pulls"]],
  });
}
