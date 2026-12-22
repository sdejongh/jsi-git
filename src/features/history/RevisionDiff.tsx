import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileChange } from "@/bindings/FileChange";
import { EmptyState, ErrorState, SkeletonRows } from "@/components";
import { canCompareImages, FileDiffView, readContextFrom, useDiffOptions } from "@/components/diff";
import { useHistoryDiff } from "@/ipc/history";
import { queryClient, repoKey, useRepoQuery } from "@/ipc/queries";
import { getDiffSides } from "@/ipc/status";
import type { RepoId } from "@/ipc/types";

/** For a file that is too large to read at once, when it is asked for all the same. */
const EXTENDED_LIMIT = 64 * 1024 * 1024;

/** What changed in a file between two revisions. Give it a `key`, so that each file starts at the top. */
export function RevisionDiff({
  repoId,
  target,
  file,
}: {
  repoId: RepoId;
  target: DiffTarget;
  file: Pick<FileChange, "path" | "originalPath">;
}) {
  const { t } = useTranslation("history");
  const chosen = useDiffOptions();
  const [isExtended, setExtended] = useState(false);
  const options = isExtended ? { ...chosen, maxBytes: EXTENDED_LIMIT } : chosen;
  const { path, originalPath } = file;
  const { data, error, isPending, refetch } = useHistoryDiff(repoId, target, path, originalPath, options);
  const sidesName = ["sides", target, path];
  const readSides = () => getDiffSides(repoId, { target, path, originalPath });
  const hasImages = !!data && canCompareImages(data);
  const images = useRepoQuery(repoId, "refs", sidesName, readSides, { enabled: hasImages });
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (isPending) return <SkeletonRows count={4} />;
  if (!data) return <EmptyState title={t("noDifference")} />;
  return (
    <FileDiffView
      diff={data}
      options={options}
      sides={hasImages ? (images.isLoading ? "loading" : (images.data ?? undefined)) : undefined}
      onLoadLarge={isExtended ? undefined : () => setExtended(true)}
      onReadContext={async (range) =>
        readContextFrom(
          await queryClient.fetchQuery({
            queryKey: repoKey(repoId, "refs", ...sidesName),
            queryFn: readSides,
          }),
          range,
        )
      }
    />
  );
}
