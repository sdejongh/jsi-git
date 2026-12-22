import { FileCheck2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, EmptyState, ErrorState, PanelHeader, SkeletonRows } from "@/components";
import { canCompareImages, FileDiffView, readContextFrom, useDiffOptions } from "@/components/diff";
import type { ViewProps } from "@/extensions";
import { queryClient, repoKey, useRepoQuery } from "@/ipc/queries";
import { type FileToCompare, getDiffSides, getFileDiff, useStatus } from "@/ipc/status";
import { useViewSelection } from "@/stores/workspace";

/** The changes of the selected file, only to read. */
export default function FileDiff({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("changes");
  const [selected] = useViewSelection(repoId, viewId);
  if (selected.length > 1) return <EmptyState title={t("several", { count: selected.length })} />;
  const key = selected[0] ?? "";
  return <SelectedFile key={key} repoId={repoId} area={key.slice(0, key.indexOf(":"))} path={pathOf(key)} />;
}

const pathOf = (key: string) => key.slice(key.indexOf(":") + 1);
/** Far beyond what anyone reads, but a limit all the same: the difference is held in memory. */
const EXTENDED_LIMIT = 64 * 1024 * 1024;

function SelectedFile({ repoId, area, path }: { repoId: string; area: string; path: string }) {
  const { t } = useTranslation("changes");
  const chosen = useDiffOptions();
  const [isExtended, setExtended] = useState(false);
  const options = isExtended ? { ...chosen, maxBytes: EXTENDED_LIMIT } : chosen;
  const { data: status } = useStatus(repoId);
  const file: FileToCompare = {
    target: { type: area === "staged" ? "staged" : "unstaged" },
    path,
    originalPath: status?.files.find((entry) => entry.path === path)?.originalPath ?? null,
  };
  const { data, error, isPending, refetch } = useRepoQuery(
    repoId,
    "status",
    ["diff", file, options],
    () => getFileDiff(repoId, file, options),
    { enabled: status !== undefined },
  );
  const sidesName = ["sides", file];
  const readSides = () => getDiffSides(repoId, file);
  const hasImages = !!data && canCompareImages(data);
  const images = useRepoQuery(repoId, "status", sidesName, readSides, { enabled: hasImages });

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (isPending) return <SkeletonRows />;
  if (!data) {
    return (
      <>
        <PanelHeader title={t("title")} />
        <EmptyState icon={FileCheck2} title={t("noDifference")} />
      </>
    );
  }
  return (
    <FileDiffView
      diff={data}
      options={options}
      meta={<Badge>{t(`area.${area}`)}</Badge>}
      sides={hasImages ? (images.isLoading ? "loading" : (images.data ?? undefined)) : undefined}
      onLoadLarge={isExtended ? undefined : () => setExtended(true)}
      onReadContext={async (range) =>
        readContextFrom(
          await queryClient.fetchQuery({
            queryKey: repoKey(repoId, "status", ...sidesName),
            queryFn: readSides,
          }),
          range,
        )
      }
    />
  );
}
