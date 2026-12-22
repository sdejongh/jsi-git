import { Files, GitCommitHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyState, ErrorState, SkeletonRows, type TabItem, Tabs } from "@/components";
import { type ListedFile, RevisionFiles } from "@/components/files";
import { CommitList } from "@/components/refs";
import { useBranchComparison } from "@/ipc/branch";
import { useDiffFiles } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";

export interface Side {
  name: string;
  revision: string;
}

/** The commits that each side has alone, and the files `head` changed since they separated. */
export function Comparison({
  repoId,
  base,
  head,
  onNavigate,
}: {
  repoId: RepoId;
  base: Side;
  head: Side;
  onNavigate?: () => void;
}) {
  const { t } = useTranslation("branches");
  const { data, error, refetch } = useBranchComparison(repoId, base.revision, head.revision);
  if (base.revision === head.revision) return <EmptyState title={t("compare.same")} />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows count={5} />;
  const { mergeBases, onlyLeft, onlyRight, leftTotal, rightTotal } = data;
  const [from] = mergeBases;
  const commits = (side: Side, other: Side, list: typeof onlyLeft, total: number) =>
    total === 0 ? (
      <EmptyState
        icon={GitCommitHorizontal}
        title={t("compare.nothingMore", { name: side.name, other: other.name })}
      />
    ) : (
      <CommitList
        repoId={repoId}
        commits={list}
        total={total}
        label={t("compare.only", { name: side.name })}
        onOpen={onNavigate}
      />
    );
  const items: TabItem[] = [
    {
      value: "head",
      label: t("compare.only", { name: head.name }),
      icon: GitCommitHorizontal,
      count: rightTotal,
      content: commits(head, base, onlyRight, rightTotal),
    },
    {
      value: "base",
      label: t("compare.only", { name: base.name }),
      icon: GitCommitHorizontal,
      count: leftTotal,
      content: commits(base, head, onlyLeft, leftTotal),
    },
    {
      value: "files",
      label: t("compare.files"),
      icon: Files,
      content:
        from === undefined ? (
          <EmptyState title={t("compare.unrelated")} description={t("compare.unrelatedHelp")} />
        ) : (
          <ComparedFiles repoId={repoId} from={from} to={head.revision} name={head.name} />
        ),
    },
  ];
  return (
    <Tabs
      // Starts on the side that has something to show.
      key={`${base.revision} ${head.revision}`}
      defaultValue={rightTotal === 0 && leftTotal > 0 ? "base" : "head"}
      label={t("compare.title")}
      items={items}
    />
  );
}

function ComparedFiles({
  repoId,
  from,
  to,
  name,
}: {
  repoId: RepoId;
  from: string;
  to: string;
  name: string;
}) {
  const { t } = useTranslation("branches");
  const target = { type: "revisions" as const, from, to };
  const { data, error, refetch } = useDiffFiles(repoId, target);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows count={5} />;
  if (data.length === 0) return <EmptyState title={t("compare.noFiles", { name })} />;
  const files = data.map((file): ListedFile => ({ file, target, sha: to }));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <p className="shrink-0 px-pad py-1.5 text-muted text-sm">
        {t("compare.filesHelp", { count: files.length, name })}
      </p>
      <RevisionFiles repoId={repoId} files={files} className="border-line border-t" />
    </div>
  );
}
