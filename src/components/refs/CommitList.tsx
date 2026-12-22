import { useTranslation } from "react-i18next";
import type { ComparedCommit } from "@/bindings/ComparedCommit";
import { navigate } from "@/extensions/actions";
import type { RepoId } from "@/ipc/types";
import { Avatar } from "../Avatar";
import { cn } from "../cn";
import { RelativeTime, Sha } from "../Text";
import { VirtualList } from "../VirtualList";

const keyOf = (commit: ComparedCommit) => commit.oid;

/** Shows a commit in the history. */
export const openCommit = (repoId: RepoId, sha: string) => navigate("history", { sha }, repoId);

/** Commits as a list that fills its parent. Enter shows one in the history. */
export function CommitList({
  repoId,
  commits,
  total,
  label,
  onOpen,
}: {
  repoId: RepoId;
  commits: readonly ComparedCommit[];
  total: number;
  label: string;
  /** Called before leaving, for example to close a dialog. */
  onOpen?: () => void;
}) {
  const { t } = useTranslation("components");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <VirtualList
        items={commits}
        getKey={keyOf}
        getText={(commit) => commit.subject}
        label={label}
        onActivate={({ oid }) => {
          onOpen?.();
          openCommit(repoId, oid);
        }}
        renderRow={(commit) => (
          <>
            <Avatar name={commit.authorName} size={20} />
            <span className="ml-2.5 min-w-0 flex-1 truncate" title={commit.subject}>
              {commit.subject}
            </span>
            <RelativeTime value={commit.time * 1000} short className="ml-3 text-sm text-subtle" />
            <Sha value={commit.oid} className="ml-3 text-xs" />
          </>
        )}
      />
      {total > commits.length && (
        <p className="shrink-0 border-line border-t px-pad py-1.5 text-muted text-sm">
          {t("refs.firstOf", { count: commits.length, total })}
        </p>
      )}
    </div>
  );
}

/** A few commits inside a dialog, only to read. */
export function CommitLines({
  commits,
  total,
  className,
}: {
  commits: readonly ComparedCommit[];
  total: number;
  className?: string;
}) {
  const { t } = useTranslation("components");
  return (
    <ul
      className={cn("max-h-44 overflow-y-auto rounded-control border border-line bg-sunken py-1", className)}
    >
      {commits.map((commit) => (
        <li key={commit.oid} className="flex items-center gap-3 px-3 py-1 text-sm compact:py-0.5">
          <Sha value={commit.oid} className="text-xs" />
          <span className="min-w-0 flex-1 truncate" title={commit.subject}>
            {commit.subject}
          </span>
          <RelativeTime value={commit.time * 1000} short className="text-subtle" />
        </li>
      ))}
      {total > commits.length && (
        <li className="px-3 py-1 text-muted text-sm">{t("refs.more", { count: total - commits.length })}</li>
      )}
    </ul>
  );
}
