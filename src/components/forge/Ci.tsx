import {
  Ban,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CirclePause,
  CircleSlash,
  CircleX,
  ExternalLink,
  LoaderCircle,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CiState } from "@/bindings/forge/CiState";
import { getCommitStatus, usePlace } from "@/ipc/forge";
import { Button, IconButton } from "../Button";
import { cn } from "../cn";
import { EmptyState, SkeletonRows } from "../Feedback";
import type { IconType } from "../types";
import type { Hosted } from "./hosted";
import { ForgeProblem } from "./Problem";
import { browse } from "./run";

const looks: Record<CiState, [icon: IconType, colour: string]> = {
  pending: [CircleDashed, "text-modified"],
  running: [LoaderCircle, "text-modified"],
  success: [CircleCheck, "text-added"],
  failure: [CircleX, "text-removed"],
  cancelled: [Ban, "text-muted"],
  skipped: [CircleSlash, "text-subtle"],
  manual: [CirclePause, "text-muted"],
  neutral: [CircleDot, "text-muted"],
  unknown: [CircleAlert, "text-muted"],
};

/** The state of a check. Each has its own shape: the colour only repeats it. */
export function CiIcon({ state, className }: { state: CiState; className?: string }) {
  const { t } = useTranslation("forge");
  const [Icon, colour] = looks[state];
  return (
    <span role="img" aria-label={t(`ci.${state}`)} title={t(`ci.${state}`)} className="inline-flex shrink-0">
      <Icon className={cn("size-icon", colour, className)} aria-hidden />
    </span>
  );
}

export const isActive = (state: CiState | null | undefined): boolean =>
  state === "pending" || state === "running";

/** While checks run, and as long as they are on screen. */
export const activePolling = 30_000;

export const useCommitStatus = (hosted: Hosted | null, sha: string | null, enabled = true) =>
  usePlace(hosted, ["ci", "status", sha], (place) => getCommitStatus(place, sha as string), {
    enabled: enabled && sha !== null,
    refetchInterval: ({ state }) => (isActive(state.data?.state) ? activePolling : false),
  });

/** What was checked on a commit, with the way to each log. */
export function Checks({ hosted, sha }: { hosted: Hosted; sha: string }) {
  const { t } = useTranslation("forge");
  const { data, error, refetch } = useCommitStatus(hosted, sha);
  if (!data) {
    if (error)
      return <ForgeProblem error={error} account={hosted.account} onRetry={() => void refetch()} />;
    return <SkeletonRows count={4} />;
  }
  if (data.checks.length === 0) {
    return (
      <EmptyState
        icon={CircleDashed}
        title={t("ci.none")}
        guidance={t("ci.noneHelp")}
        actions={<Button onClick={() => void refetch()}>{t("refresh")}</Button>}
      />
    );
  }
  return (
    <div className="p-pad">
      {data.state && (
        <p className="mb-3 flex items-center gap-2 font-medium">
          <CiIcon state={data.state} />
          {t(`ci.summary.${data.state}`)}
        </p>
      )}
      <ul className="divide-y divide-line rounded-panel border border-line bg-raised">
        {data.checks.map(({ name, state, description, url }) => (
          <li key={`${name}/${url}`} className="flex min-h-row items-center gap-3 px-3 py-1">
            <CiIcon state={state} />
            <span className="min-w-0 flex-1">
              <span className="block truncate" title={name}>
                {name}
              </span>
              {description && <span className="block truncate text-muted text-sm">{description}</span>}
            </span>
            {url && (
              <IconButton
                icon={ExternalLink}
                size="sm"
                label={t("ci.openLog", { name })}
                onClick={() => void browse(url)}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
