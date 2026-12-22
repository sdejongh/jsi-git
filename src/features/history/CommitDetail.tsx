import { useTranslation } from "react-i18next";
import {
  Avatar,
  cn,
  EmptyState,
  ErrorState,
  FilePath,
  PanelHeader,
  RelativeTime,
  Sha,
  SkeletonRows,
  Tabs,
} from "@/components";
import { TargetMenu, useDetailTabs, type ViewProps } from "@/extensions";
import { useCommit } from "@/ipc/history";
import type { CommitDetail as Commit, FileChange, RepoId } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { RefBadge } from "./RefBadge";

export default function CommitDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("history");
  const [selected] = useViewSelection(repoId, viewId);
  const sha = selected.length === 1 ? (selected[0] ?? null) : null;
  const { data, error, isPending, refetch } = useCommit(repoId, sha);
  if (selected.length > 1) return <EmptyState title={t("several", { count: selected.length })} />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  return (
    <>
      <PanelHeader title={t("commit")} meta={sha && <Sha value={sha} />} />
      {isPending ? <SkeletonRows /> : <Content key={data.sha} repoId={repoId} commit={data} />}
    </>
  );
}

function Content({ repoId, commit }: { repoId: RepoId; commit: Commit }) {
  const { t } = useTranslation("history");
  const extra = useDetailTabs("commit", { repoId, commits: [commit] });
  return (
    <>
      <div className="max-h-[46%] shrink-0 overflow-y-auto border-line border-b px-pad py-4 compact:py-2.5">
        <h3 className="select-text text-pretty font-semibold text-lg">{commit.subject}</h3>
        <div className="mt-2.5 flex items-center gap-2.5">
          <Avatar name={commit.author.name} size={28} />
          <div className="min-w-0 leading-tight">
            <p className="truncate font-medium">{commit.author.name}</p>
            <p className="text-muted text-sm">
              <RelativeTime value={commit.authoredAt} />
            </p>
          </div>
        </div>
        {commit.refs.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {commit.refs.map((ref) => (
              <RefBadge key={`${ref.kind}/${ref.name}`} label={ref} />
            ))}
          </div>
        )}
        {commit.body && (
          <p className="mt-3 max-w-[72ch] select-text whitespace-pre-wrap text-pretty text-muted">
            {commit.body}
          </p>
        )}
      </div>
      <Tabs
        label={t("details")}
        items={[
          {
            value: "files",
            label: t("files"),
            count: commit.files.length,
            content: <Files repoId={repoId} sha={commit.sha} files={commit.files} />,
          },
          ...extra,
        ]}
      />
    </>
  );
}

function Files({ repoId, sha, files }: { repoId: RepoId; sha: string; files: FileChange[] }) {
  const { t } = useTranslation("history");
  return (
    <ul className="p-1.5 compact:p-0.5">
      {files.map((file) => (
        <TargetMenu
          key={file.path}
          type="file"
          target={{
            repoId,
            sha,
            area: "revision",
            files: [{ path: file.path, origPath: file.origPath, kind: file.kind }],
          }}
        >
          <li className="flex h-[34px] items-center gap-3 rounded-row px-2.5 hover:bg-hover compact:h-row">
            <FilePath
              path={file.path}
              className={cn("flex-1", file.kind === "deleted" && "text-muted line-through decoration-1")}
            />
            <span
              className="tabular shrink-0 text-sm"
              title={t("lines", { additions: file.additions, deletions: file.deletions })}
            >
              <span className="text-added">+{file.additions}</span>{" "}
              <span className="text-removed">−{file.deletions}</span>
            </span>
          </li>
        </TargetMenu>
      ))}
    </ul>
  );
}
