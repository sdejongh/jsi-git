import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { formatCommand } from "@/components/CommandPreview";
import { navigate, runOperation } from "@/extensions/actions";
import { fetchRemote, pullBranch, pushBranch } from "@/ipc/remote";
import type { RepoSummary } from "@/ipc/types";

export function runFetch(repo: RepoSummary) {
  return runOperation({
    repoId: repo.id,
    title: i18n.t("shell:sync.fetching", { name: repo.name }),
    command: formatCommand("fetch", "--prune"),
    run: (opId) => fetchRemote(repo.id, opId),
  });
}

export function runPull(repo: RepoSummary) {
  return runOperation({
    repoId: repo.id,
    title: i18n.t("shell:sync.pulling", { name: repo.branch }),
    command: formatCommand("pull"),
    run: (opId) => pullBranch(repo.id, opId),
    success: i18n.t("shell:sync.pulled", { count: repo.behind }),
    undoable: true,
  });
}

export function runPush(repo: RepoSummary) {
  const publish = repo.upstream === null;
  return runOperation({
    repoId: repo.id,
    title: i18n.t("shell:sync.pushing", { name: repo.branch }),
    command: formatCommand("push", publish && "--set-upstream", publish && "origin", publish && repo.branch),
    run: (opId) => pushBranch(repo.id, opId, publish),
    success: publish
      ? i18n.t("shell:sync.published", { name: repo.branch })
      : i18n.t("shell:sync.pushed", { count: repo.ahead }),
  });
}

export type NextStep = "resolve" | "pull" | "push" | "publish" | "fetch";

/** The most useful action now, which Guided mode puts forward. */
export function nextStep(repo: RepoSummary): NextStep {
  if (repo.conflicts > 0) return "resolve";
  if (repo.behind > 0) return "pull";
  if (repo.upstream === null && repo.branch !== null) return "publish";
  if (repo.ahead > 0) return "push";
  return "fetch";
}

export function useNextStep(repo: RepoSummary) {
  const { t } = useTranslation("shell");
  const step = nextStep(repo);
  const actions = {
    resolve: () => navigate("conflicts"),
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
