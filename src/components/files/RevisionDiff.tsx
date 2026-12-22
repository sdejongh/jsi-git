import { FileCheck2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileDiff } from "@/bindings/FileDiff";
import {
  canCompareImages,
  FileDiffView,
  type LineAnchor,
  type LineAnchorKey,
  readContextFrom,
  useDiffOptions,
} from "@/components/diff";
import { queryClient, repoKey, useRepoQuery } from "@/ipc/queries";
import { type FileToCompare, getDiffSides, getFileDiff } from "@/ipc/status";
import type { RepoId } from "@/ipc/types";
import { EmptyState, ErrorState, SkeletonRows } from "../Feedback";
import { PanelCloseContext } from "../PanelHeader";

/** Far beyond what anyone reads, but a limit all the same: the difference is held in memory. */
const extendedLimit = 64 * 1024 * 1024;

/** What to write under the lines, and to offer on them. */
export interface LineNotes {
  annotations?: ReadonlyMap<LineAnchorKey, ReactNode>;
  onAddComment?: (anchor: LineAnchor, diff: FileDiff) => void;
}

/** The changes of one file between two revisions, only to read. Give it a `key` made of what is compared. */
export function RevisionDiff({
  repoId,
  file,
  meta,
  notes,
}: {
  repoId: RepoId;
  file: FileToCompare;
  meta?: ReactNode;
  notes?: LineNotes;
}) {
  const { t } = useTranslation("components");
  const chosen = useDiffOptions();
  const [isExtended, setExtended] = useState(false);
  const options = isExtended ? { ...chosen, maxBytes: extendedLimit } : chosen;
  const { data, error, isPending, refetch } = useRepoQuery(
    repoId,
    "refs",
    ["revisionDiff", file, options],
    () => getFileDiff(repoId, file, options),
  );
  const sidesName = ["revisionSides", file];
  const readSides = () => getDiffSides(repoId, file);
  const hasImages = !!data && canCompareImages(data);
  const images = useRepoQuery(repoId, "refs", sidesName, readSides, { enabled: hasImages });

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (isPending) return <SkeletonRows count={4} />;
  if (!data) return <EmptyState icon={FileCheck2} title={t("files.noDifference")} />;
  const { annotations, onAddComment } = notes ?? {};
  // The panel around has its own button to close.
  return (
    <PanelCloseContext.Provider value={null}>
      <FileDiffView
        diff={data}
        options={options}
        meta={meta}
        annotations={annotations}
        onAddComment={onAddComment && ((anchor) => onAddComment(anchor, data))}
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
    </PanelCloseContext.Provider>
  );
}
