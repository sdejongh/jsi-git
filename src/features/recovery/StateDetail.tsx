import { ChevronDown, GitBranchPlus, History } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DiffTarget } from "@/bindings/DiffTarget";
import { Button, cn, ErrorState, Explain, Menu, type MenuEntry, Sha, SkeletonRows } from "@/components";
import { RevisionFiles } from "@/components/files";
import { targetMenuEntries } from "@/extensions";
import { useCommit, useComparison, useDiffFiles } from "@/ipc/history";
import type { Repository } from "@/ipc/types";
import { createBranchOn, goBack } from "./actions";

interface StateDetailProps {
  repo: Repository;
  oid: string;
  title: ReactNode;
  meta?: ReactNode;
  /** "now" compares with the current state, "commit" shows what the commit itself changed. */
  shows: "now" | "commit";
  canGoBack: boolean;
  entries?: MenuEntry[];
}

/** A past state: how it differs from now, and the ways to get it back. */
export function StateDetail({ repo, oid, title, meta, shows, canGoBack, entries = [] }: StateDetailProps) {
  const { t } = useTranslation("recovery");
  const detail = useCommit(repo.id, oid);
  const commit = detail.data?.commit;
  const isHere = oid === repo.headSha;
  const target = useMemo<DiffTarget>(
    () =>
      shows === "commit" ? { type: "commit", revision: oid } : { type: "revisions", from: "HEAD", to: oid },
    [shows, oid],
  );
  const files = useDiffFiles(repo.id, target);
  const error = detail.error ?? files.error;
  const actions = (): MenuEntry[] =>
    commit
      ? [
          ...targetMenuEntries("commit", {
            repoId: repo.id,
            commits: [{ sha: oid, subject: commit.subject, parents: commit.parents }],
          }),
          ...entries,
        ]
      : entries;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-line border-b px-pad py-3 compact:py-2">
        <div className="min-w-0">
          <h3 className="text-pretty font-semibold text-lg compact:text-base">{title}</h3>
          <p className="mt-0.5 flex min-w-0 items-center gap-2 text-muted text-sm">
            <Sha value={oid} className="text-xs" />
            {shows === "now" && <span className="min-w-0 truncate">{commit?.subject}</span>}
          </p>
          {meta}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            icon={GitBranchPlus}
            onClick={() => void createBranchOn(repo.id, oid, commit?.subject ?? "")}
          >
            {t("branch.action")}
          </Button>
          {canGoBack && !isHere && (
            <Button size="sm" icon={History} onClick={() => void goBack(repo.id, oid)}>
              {t("goBack.action", { branch: repo.branch ?? "HEAD" })}
            </Button>
          )}
          <Menu
            align="end"
            trigger={
              <Button size="sm">
                {t("more")}
                <ChevronDown className="size-4 text-subtle" aria-hidden />
              </Button>
            }
            entries={actions}
          />
        </div>
        <Explain>{t(canGoBack && !isHere ? "goBack.help" : "branch.explain")}</Explain>
      </div>
      {error ? (
        <ErrorState error={error} onRetry={() => void files.refetch()} />
      ) : isHere && shows === "now" ? (
        <p className="px-pad py-4 text-muted">{t("here")}</p>
      ) : (
        <>
          {shows === "now" && <Distance repo={repo} oid={oid} />}
          <p className="shrink-0 px-pad pt-2 pb-1 text-muted text-sm">
            {t(shows === "now" ? "files.now" : "files.commit", { count: files.data?.length ?? 0 })}
          </p>
          {files.data ? (
            <RevisionFiles
              key={oid}
              repoId={repo.id}
              files={files.data.map((file) => ({ file, target, sha: oid }))}
            />
          ) : (
            <SkeletonRows count={4} />
          )}
        </>
      )}
    </div>
  );
}

/** The commits that make the difference with the current branch, in both directions. */
function Distance({ repo, oid }: { repo: Repository; oid: string }) {
  const { t } = useTranslation("recovery");
  const { data } = useComparison(repo.id, "HEAD", oid);
  if (!data) return null;
  const side = (key: "back" | "away", commits: typeof data.onlyLeft, total: number) =>
    total > 0 && (
      <section className="min-w-0 flex-1 basis-60">
        <h4 className={cn("font-medium text-sm", key === "back" ? "text-added" : "text-removed")}>
          {t(`distance.${key}`, { count: total })}
        </h4>
        <ul className="text-sm">
          {commits.slice(0, 3).map((commit) => (
            <li key={commit.oid} className="flex min-w-0 items-center gap-2">
              <Sha value={commit.oid} className="text-xs" />
              <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
            </li>
          ))}
          {total > 3 && <li className="text-muted">{t("distance.more", { count: total - 3 })}</li>}
        </ul>
      </section>
    );
  return (
    <div className="flex max-h-[34%] shrink-0 flex-wrap gap-x-6 gap-y-2 overflow-y-auto border-line border-b px-pad py-2">
      {side("back", data.onlyRight, data.rightTotal)}
      {side("away", data.onlyLeft, data.leftTotal)}
      {data.leftTotal + data.rightTotal === 0 && <p className="text-muted text-sm">{t("distance.none")}</p>}
    </div>
  );
}
