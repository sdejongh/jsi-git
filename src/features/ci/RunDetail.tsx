import { ExternalLink, GitCommitHorizontal, MoreHorizontal, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CiJob } from "@/bindings/forge/CiJob";
import type { CiRun } from "@/bindings/forge/CiRun";
import type { RerunTarget } from "@/bindings/forge/RerunTarget";
import {
  Button,
  chooseAction,
  EmptyState,
  IconButton,
  Menu,
  type MenuEntry,
  PanelHeader,
  Sha,
  SkeletonRows,
} from "@/components";
import {
  activePolling,
  browse,
  CiIcon,
  ForgeProblem,
  type Hosted,
  isActive,
  RefreshButton,
  runOnPlatform,
  StaleNotice,
  timeOf,
  useHosted,
  When,
} from "@/components/forge";
import { openCommit } from "@/components/refs";
import type { ViewProps } from "@/extensions";
import { listJobs, placeKey, rerun, usePlace } from "@/ipc/forge";
import { queryClient } from "@/ipc/queries";
import { useViewSelection } from "@/stores/workspace";

export default function RunDetail({ repoId, viewId }: ViewProps) {
  const hosted = useHosted(repoId);
  const [[selected]] = useViewSelection(repoId, viewId);
  const id = Number(selected);
  if (!hosted || !id) return null;
  return <One key={`${hosted.remote}/${id}`} hosted={hosted} id={id} />;
}

/** The list already has what is known of a run: no platform needs another request for it. */
function knownRun(hosted: Hosted, id: number): CiRun | undefined {
  const lists = queryClient.getQueriesData<{ pages: { items: CiRun[] }[] }>({
    queryKey: placeKey(hosted, "ci", "runs"),
  });
  return lists
    .flatMap(([, data]) => data?.pages ?? [])
    .flatMap((page) => page.items)
    .find((run) => run.id === id);
}

/** "2 min 5 s". */
function duration({ startedAt, finishedAt }: CiJob, language: string): string | null {
  const start = timeOf(startedAt);
  const end = timeOf(finishedAt);
  if (start === null || end === null || end < start) return null;
  const seconds = Math.round((end - start) / 1000);
  const unit = (value: number, name: string) =>
    new Intl.NumberFormat(language, { style: "unit", unit: name, unitDisplay: "short" }).format(value);
  return seconds < 60
    ? unit(seconds, "second")
    : `${unit(Math.floor(seconds / 60), "minute")} ${unit(seconds % 60, "second")}`;
}

function One({ hosted, id }: { hosted: Hosted; id: number }) {
  const { t, i18n } = useTranslation("ci");
  const { capabilities } = hosted.account;
  const run = knownRun(hosted, id);
  const { data, error, refetch, isFetching, dataUpdatedAt } = usePlace(
    hosted,
    ["ci", "jobs", id],
    (place) => listJobs(place, id),
    {
      refetchInterval: ({ state }) =>
        state.data?.items.some((job) => isActive(job.state)) ? activePolling : false,
    },
  );
  const again = async (target: RerunTarget, name: string) => {
    // It uses time and may deploy: what a job does is not known here.
    const choice = await chooseAction<"run">({
      title: t("rerun.confirm", { name }),
      description: t("rerun.help"),
      choices: [{ value: "run", label: t("rerun.submit"), help: t("rerun.submitHelp") }],
    });
    if (!choice) return;
    await runOnPlatform({
      place: hosted,
      title: t("rerun.running", { name }),
      run: () => rerun(hosted, target),
      success: t("rerun.done", { name }),
      reads: [["ci"]],
    });
  };
  const jobs = data?.items ?? [];
  const isOver = !jobs.some((job) => isActive(job.state));
  const hasFailed = jobs.some((job) => job.state === "failure");
  const name = run?.name ?? `#${id}`;
  const url = run?.webUrl;
  return (
    <>
      <PanelHeader
        title={name}
        meta={run && <CiIcon state={run.state} />}
        actions={
          <>
            <RefreshButton busy={isFetching} onClick={() => void refetch()} />
            {url && (
              <IconButton
                icon={ExternalLink}
                size="sm"
                label={t("forge:openInBrowser")}
                onClick={() => void browse(url)}
              />
            )}
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto p-pad">
        {run && (
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
            {run.branch && <code>{run.branch}</code>}
            <Sha value={run.sha} />
            {run.event && <span className="text-muted">{run.event}</span>}
            <When date={run.createdAt} className="text-muted" />
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {capabilities.rerunFailedJobs && hasFailed && isOver && (
            <Button
              size="sm"
              variant="primary"
              icon={RotateCw}
              onClick={() => void again({ target: "failedJobs", runId: id }, name)}
            >
              {t("rerun.failed")}
            </Button>
          )}
          {capabilities.rerunRun && isOver && data && (
            <Button size="sm" icon={RotateCw} onClick={() => void again({ target: "run", runId: id }, name)}>
              {t("rerun.all")}
            </Button>
          )}
          {run && (
            <Button size="sm" icon={GitCommitHorizontal} onClick={() => openCommit(hosted.repoId, run.sha)}>
              {t("showCommit")}
            </Button>
          )}
        </div>
        <StaleNotice
          error={data ? error : null}
          updatedAt={dataUpdatedAt}
          onRetry={() => void refetch()}
        />
        {!data ? (
          error ? (
            <ForgeProblem error={error} account={hosted.account} onRetry={() => void refetch()} />
          ) : (
            <SkeletonRows count={4} />
          )
        ) : jobs.length === 0 ? (
          <EmptyState title={t("noJobs")} />
        ) : (
          <ul className="mt-4 divide-y divide-line rounded-panel border border-line bg-raised" aria-label={t("jobs")}>
            {jobs.map((job) => {
              const { logUrl } = job;
              const entries: MenuEntry[] = capabilities.rerunJob
                ? [
                    {
                      id: "rerun",
                      label: t("rerun.job"),
                      icon: RotateCw,
                      disabled: isActive(job.state),
                      onSelect: () => void again({ target: "job", runId: id, jobId: job.id }, job.name),
                    },
                  ]
                : [];
              return (
                <li key={job.id} className="flex min-h-row items-center gap-3 px-3 py-1">
                  <CiIcon state={job.state} />
                  <span className="min-w-0 flex-1 truncate" title={job.name}>
                    {job.stage && <span className="text-muted">{job.stage} / </span>}
                    {job.name}
                  </span>
                  <span className="tabular shrink-0 text-muted text-sm">{duration(job, i18n.language)}</span>
                  {logUrl && (
                    <Button size="sm" icon={ExternalLink} onClick={() => void browse(logUrl)}>
                      {t("log")}
                    </Button>
                  )}
                  {entries.length > 0 && (
                    <Menu
                      align="end"
                      trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("forge:more")} />}
                      entries={entries}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {data?.truncated && <p className="pt-2 text-muted text-sm">{t("forge:truncated")}</p>}
      </div>
    </>
  );
}
