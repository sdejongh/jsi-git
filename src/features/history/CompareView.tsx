import { ArrowLeftRight, ArrowRight } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ComparedCommit } from "@/bindings/ComparedCommit";
import { ErrorState, IconButton, Sha, SkeletonRows } from "@/components";
import { useComparison } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { ChangedFiles } from "./ChangedFiles";
import { showCommit } from "./store";

/** What differs between two commits: the commits of each side, and the files. */
export function CompareView({
  repoId,
  from,
  to,
  onNavigate,
}: {
  repoId: RepoId;
  from: string;
  to: string;
  /** Called before the history moves to a commit, to close a dialog. */
  onNavigate?: () => void;
}) {
  const { t } = useTranslation("history");
  const [swapped, setSwapped] = useState(false);
  const [left, right] = swapped ? [to, from] : [from, to];
  const { data, error, refetch } = useComparison(repoId, left, right);
  const go = (oid: string) => {
    onNavigate?.();
    showCommit(repoId, oid);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-line border-b px-pad py-2 compact:py-1">
        <span className="text-muted text-sm">{t("compare.from")}</span>
        <Sha value={left} />
        <ArrowRight className="size-3.5 shrink-0 text-subtle" aria-hidden />
        <span className="text-muted text-sm">{t("compare.to")}</span>
        <Sha value={right} />
        <IconButton
          icon={ArrowLeftRight}
          size="sm"
          label={t("compare.swap")}
          className="ml-auto"
          onClick={() => setSwapped(!swapped)}
        />
      </div>
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data ? (
        <SkeletonRows count={4} />
      ) : (
        <div className="max-h-[34%] shrink-0 overflow-y-auto border-line border-b px-pad py-2 compact:py-1">
          {data.mergeBases.length === 0 && <p className="text-muted text-sm">{t("compare.unrelated")}</p>}
          <Side
            title={t("compare.onlyIn", { hash: right.slice(0, 8), count: data.rightTotal })}
            commits={data.onlyRight}
            total={data.rightTotal}
            onOpen={go}
          />
          <Side
            title={t("compare.onlyIn", { hash: left.slice(0, 8), count: data.leftTotal })}
            commits={data.onlyLeft}
            total={data.leftTotal}
            onOpen={go}
          />
        </div>
      )}
      <ChangedFiles repoId={repoId} target={{ type: "revisions", from: left, to: right }} sha={right} />
    </div>
  );
}

/** Enough to recognise the commits; the history shows them all. */
const shown = 30;

function Side({
  title,
  commits,
  total,
  onOpen,
}: {
  title: string;
  commits: ComparedCommit[];
  total: number;
  onOpen: (oid: string) => void;
}) {
  const { t } = useTranslation("history");
  return (
    <section className="mb-1">
      <h4 className="font-medium text-sm">{title}</h4>
      <ul>
        {commits.slice(0, shown).map((commit) => (
          <li key={commit.oid}>
            <button
              type="button"
              onClick={() => onOpen(commit.oid)}
              className="flex w-full min-w-0 items-center gap-2 rounded-row px-1 text-left text-sm hover:bg-hover"
            >
              <Sha value={commit.oid} className="select-none text-xs" />
              <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
              <span className="max-w-[30%] shrink-0 truncate text-subtle text-xs">{commit.authorName}</span>
            </button>
          </li>
        ))}
      </ul>
      {total > shown && (
        <p className="px-1 text-subtle text-xs">{t("compare.more", { count: total - shown })}</p>
      )}
    </section>
  );
}
