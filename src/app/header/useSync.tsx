import i18n from "i18next";
import { useTranslation } from "react-i18next";
import type { PullMode } from "@/bindings/PullMode";
import type { PullOptions } from "@/bindings/PullOptions";
import type { PullResult } from "@/bindings/PullResult";
import type { PushedRef } from "@/bindings/PushedRef";
import type { PushResult } from "@/bindings/PushResult";
import { chooseAction } from "@/components/ChoiceDialog";
import { formatCommand } from "@/components/CommandPreview";
import { openDialog } from "@/components/overlays";
import { toast } from "@/components/Toast";
import { guard, runOperation, showConflicts } from "@/extensions/actions";
import { undoOperation } from "@/extensions/undo";
import { GitError } from "@/ipc/errors";
import { compareRevisions } from "@/ipc/history";
import { fetchRemote, getPushDestination, listRemotes, pullBranch, pushRefs } from "@/ipc/remote";
import { getSummary } from "@/ipc/repo";
import type { ErrorKind, Repository } from "@/ipc/types";
import { AddRemoteDialog } from "./AddRemoteDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`shell:sync.${key}`, values);
const everything = ["status", "refs", "stash", "operation"] as const;

export async function runFetch(repo: Repository): Promise<void> {
  const fetched = await runOperation({
    repoId: repo.id,
    title: text("fetching", { name: repo.name }),
    command: formatCommand("fetch", "--all"),
    run: (opId) => fetchRemote(repo.id, opId),
  });
  if (fetched) toast({ tone: "success", title: text("fetched", { count: fetched.length }) });
}

const pullFlags: Record<PullMode, string> = {
  merge: "--no-rebase",
  mergeCommit: "--no-ff",
  fastForwardOnly: "--ff-only",
  rebase: "--rebase",
  rebaseMerges: "--rebase=merges",
};

/** Both sides have new commits, and git is not configured to choose. */
function chooseMode(repo: Repository) {
  const { branch: name, upstream } = repo;
  return chooseAction<PullMode>({
    title: text("diverged.title", { name }),
    description: text("diverged.help", { ahead: repo.ahead, behind: repo.behind }),
    choices: [
      { value: "merge", label: text("diverged.merge"), help: text("diverged.mergeHelp") },
      { value: "rebase", label: text("diverged.rebase"), help: text("diverged.rebaseHelp", { upstream }) },
    ],
  });
}

/** How many commits of the other side came in, or null when it cannot be told. */
async function countPulled(repoId: string, { outcome, oldOid, newOid }: PullResult): Promise<number | null> {
  // After a rebase, the commits of the user are new too.
  if (!oldOid || !newOid || outcome.type === "rebased") return null;
  try {
    const { rightTotal } = await compareRevisions(repoId, oldOid, newOid);
    return (outcome.type === "merged" ? rightTotal - 1 : rightTotal) || null;
  } catch {
    return null;
  }
}

/** Resolves with whether the branch now has the commits of the remote. */
export async function runPull(repo: Repository, options: PullOptions = {}): Promise<boolean> {
  let refused: ErrorKind | undefined;
  const result = await runOperation({
    repoId: repo.id,
    title: text("pulling", { name: repo.branch }),
    command: formatCommand(
      "pull",
      options.mode && pullFlags[options.mode],
      options.autostash && "--autostash",
    ),
    run: (opId) => pullBranch(repo.id, opId, options),
    refresh: [...everything],
    onError: ({ kind }) => {
      const canAsk =
        (kind === "divergentBranches" && options.mode === undefined) ||
        (kind === "dirtyWorktree" && !options.autostash);
      if (canAsk) refused = kind;
      return canAsk;
    },
  });
  if (refused === "divergentBranches") {
    const mode = await chooseMode(repo);
    return mode ? runPull(repo, { ...options, mode }) : false;
  }
  if (refused === "dirtyWorktree") {
    const choice = await chooseAction({
      title: text("dirty.title"),
      description: text("dirty.help"),
      choices: [{ value: "autostash", label: text("dirty.autostash"), help: text("dirty.autostashHelp") }],
    });
    return choice ? runPull(repo, { ...options, autostash: true }) : false;
  }
  if (!result) return false;
  const { outcome, autostashConflicts } = result;
  const onUndo = () => void undoOperation(repo.id);
  if (outcome.type === "conflicts" || autostashConflicts.length > 0) {
    const files = outcome.type === "conflicts" ? outcome.files : autostashConflicts;
    toast({
      tone: "danger",
      title: text("conflicts", { count: files.length }),
      description: text(outcome.type === "conflicts" ? "conflictsHelp" : "autostashConflicts"),
      onUndo,
    });
    showConflicts(repo.id);
    return false;
  }
  if (outcome.type === "upToDate") {
    toast({ tone: "success", title: text("nothingToPull") });
  } else {
    const count = await countPulled(repo.id, result);
    toast({
      tone: "success",
      title: count === null ? text("pulledSome") : text("pulled", { count }),
      description: outcome.type === "fastForwarded" ? undefined : text(outcome.type),
      onUndo,
    });
  }
  return true;
}

const refusals: Partial<Record<PushedRef["status"], ErrorKind>> = {
  nonFastForward: "nonFastForward",
  leaseRejected: "leaseRejected",
  alreadyExists: "alreadyExists",
  remoteRejected: "remoteRejected",
  rejected: "remoteRejected",
};

/** A push that the server refused, as an error like the others: explained, with its fix. */
function refusal({ refs, messages }: PushResult): GitError {
  const kinds = refs.map(({ status }) => refusals[status]).filter((kind) => kind !== undefined);
  const lines = refs
    .filter(({ status }) => refusals[status])
    .map((ref) => `${ref.destination}: ${ref.summary}`);
  return new GitError({
    kind: kinds[0] ?? "remoteRejected",
    message: lines.join("\n"),
    stderr: [messages.trim(), ...lines].filter(Boolean).join("\n"),
  });
}

/** The remote that gets a branch published for the first time. Asks for one if there is none. */
async function chooseRemote(repo: Repository): Promise<string | undefined> {
  const names = (await listRemotes(repo.id)).map((remote) => remote.name);
  if (names.length === 0) return openDialog<string>(<AddRemoteDialog repoId={repo.id} />);
  return names.includes("origin") ? "origin" : names[0];
}

export async function runPush(repo: Repository): Promise<void> {
  const { branch } = repo;
  if (branch === null) return;
  await guard(repo.id, async () => {
    // What is on screen can be late, for example after a pull.
    const { ahead } = (await getSummary(repo.id)).branch;
    // An upstream that was deleted is published again.
    const known = repo.upstreamGone ? null : await getPushDestination(repo.id, branch);
    const remote = known?.remote ?? (await chooseRemote(repo));
    if (!remote) return;
    const source = `refs/heads/${branch}`;
    const destination = known?.destination ?? source;
    // A branch started from another one has that one as upstream, until it is on the remote itself.
    const publish =
      known === null ||
      repo.upstream === null ||
      (!known.isConfigured && repo.upstream !== `${known.remote}/${branch}`);
    await runOperation({
      repoId: repo.id,
      title: text("pushing", { name: branch }),
      command: formatCommand("push", publish && "--set-upstream", remote, branch),
      run: async (opId) => {
        const result = await pushRefs(repo.id, opId, remote, [{ source, destination }], {
          setUpstream: publish,
        });
        if (!result.success) throw refusal(result);
        return result;
      },
      success: ({ refs }) => {
        if (publish) return text("published", { name: branch });
        const isUpToDate = refs.every(({ status }) => status === "upToDate");
        return text("pushed", { count: isUpToDate ? 0 : Math.max(1, ahead) });
      },
    });
  });
}

/** What a refused push needs. */
export async function pullThenPush(repo: Repository): Promise<void> {
  if (await runPull(repo)) await runPush(repo);
}

export type NextStep = "resolve" | "pull" | "push" | "publish" | "fetch";

/** The most useful action now, which Guided mode puts forward. */
export function nextStep(repo: Repository): NextStep {
  if (repo.conflicts > 0) return "resolve";
  if (repo.behind > 0) return "pull";
  if (repo.loaded && repo.branch !== null && repo.headSha !== null && (!repo.upstream || repo.upstreamGone)) {
    return "publish";
  }
  if (repo.ahead > 0) return "push";
  return "fetch";
}

export function useNextStep(repo: Repository) {
  const { t } = useTranslation("shell");
  const step = nextStep(repo);
  const actions: Record<NextStep, () => unknown> = {
    resolve: () => showConflicts(repo.id),
    pull: () => runPull(repo),
    push: () => runPush(repo),
    publish: () => runPush(repo),
    fetch: () => runFetch(repo),
  };
  const labels = {
    resolve: t("sync.resolve", { count: repo.conflicts }),
    pull: t("sync.pullCount", { count: repo.behind }),
    push: t("sync.pushCount", { count: repo.ahead }),
    publish: t("sync.publish"),
    fetch: t("sync.fetch"),
  };
  return { step, label: labels[step], run: actions[step] };
}
