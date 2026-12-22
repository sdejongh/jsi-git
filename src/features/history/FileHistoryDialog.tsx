import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileRevision } from "@/bindings/FileRevision";
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  RelativeTime,
  Sha,
  SkeletonRows,
  useDialogHandle,
  VirtualList,
} from "@/components";
import { navigate } from "@/extensions";
import { useFileHistory, useHistoryDiff } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { SimpleDiff } from "./SimpleDiff";
import { showCommit, viewId } from "./store";

const keyOf = (entry: FileRevision) => entry.commit.oid;

/** The life of one file, renames included. */
export function FileHistoryDialog({
  repoId,
  path,
  revision,
}: {
  repoId: RepoId;
  path: string;
  revision?: string;
}) {
  const { t } = useTranslation("history");
  const { open, close } = useDialogHandle();
  const { data, error, isPending, hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = useFileHistory(
    repoId,
    path,
    revision,
  );
  const entries = useMemo(() => data?.pages.flatMap((page) => page.entries) ?? [], [data]);
  const [chosen, setChosen] = useState<string | null>(null);
  const entry = entries.find((item) => item.commit.oid === chosen) ?? entries[0];
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("fileHistory.title")}
      description={path}
      size="xl"
      flush
      footer={
        <>
          <Button onClick={() => close()}>{t("close")}</Button>
          {entry && (
            <Button
              variant="primary"
              onClick={() => {
                navigate(viewId, {}, repoId);
                showCommit(repoId, entry.commit.oid);
                close();
              }}
            >
              {t("fileHistory.show")}
            </Button>
          )}
        </>
      }
    >
      <div className="flex h-[60vh] border-line border-t">
        {error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : isPending ? (
          <div className="flex-1">
            <SkeletonRows />
          </div>
        ) : entries.length === 0 ? (
          <EmptyState title={t("fileHistory.empty")} />
        ) : (
          <>
            <div className="flex w-[40%] shrink-0 flex-col border-line border-r">
              <VirtualList
                items={entries}
                getKey={keyOf}
                getText={(item) => item.commit.subject}
                label={t("fileHistory.title")}
                selectedKeys={entry ? [entry.commit.oid] : []}
                onSelectionChange={(keys) => setChosen(keys[0] ?? null)}
                onEndReached={hasNextPage && !isFetchingNextPage ? () => void fetchNextPage() : undefined}
                rowHeight={48}
                renderRow={(item) => (
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="truncate">{item.commit.subject}</p>
                    <p className="flex min-w-0 gap-2 text-subtle text-xs">
                      <Sha value={item.commit.oid} className="select-none" />
                      <span className="truncate">{item.commit.author.name}</span>
                      <RelativeTime value={new Date(item.commit.author.time * 1000).toISOString()} short />
                    </p>
                    {item.originalPath && (
                      <p className="truncate text-renamed text-xs" title={item.originalPath}>
                        {t(item.change === "copied" ? "fileHistory.copied" : "fileHistory.renamed", {
                          path: item.originalPath,
                        })}
                      </p>
                    )}
                  </div>
                )}
              />
            </div>
            <div className="min-w-0 flex-1 overflow-auto">
              {entry && <Diff repoId={repoId} entry={entry} />}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function Diff({ repoId, entry }: { repoId: RepoId; entry: FileRevision }) {
  const { data, error, isPending, refetch } = useHistoryDiff(
    repoId,
    { type: "commit", revision: entry.commit.oid },
    entry.path,
    entry.originalPath,
  );
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (isPending) return <SkeletonRows />;
  return <SimpleDiff diff={data} />;
}
