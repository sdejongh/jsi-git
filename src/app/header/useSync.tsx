import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { formatCommand } from "@/components/CommandPreview";
import { openDialog } from "@/components/overlays";
import { toast } from "@/components/Toast";
import { guard, runOperation, showConflicts } from "@/extensions/actions";
import { runPull } from "@/extensions/pull";
import { accepted } from "@/extensions/push";
import { fetchRemote, getPushDestination, listRemotes, pushRefs } from "@/ipc/remote";
import { getSummary } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { AddRemoteDialog } from "./AddRemoteDialog";

export { runPull };

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`shell:sync.${key}`, values);

export async function runFetch(repo: Repository): Promise<void> {
  const fetched = await runOperation({
    repoId: repo.id,
    title: text("fetching", { name: repo.name }),
    command: formatCommand("fetch", "--all"),
    run: (opId) => fetchRemote(repo.id, opId),
  });
  if (fetched) toast({ tone: "success", title: text("fetched", { count: fetched.length }) });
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
        return accepted(result);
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
