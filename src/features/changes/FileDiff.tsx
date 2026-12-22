import { useTranslation } from "react-i18next";
import type { DiffHunk } from "@/bindings/DiffHunk";
import { Badge, cn, EmptyState, ErrorState, FilePath, PanelHeader, SkeletonRows } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRepoQuery } from "@/ipc/queries";
import { getFileDiff, useStatus } from "@/ipc/status";
import { useViewSelection } from "@/stores/workspace";

/** A plain unified diff. The diff feature will replace it with the full viewer. */
export default function FileDiff({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("changes");
  const [selected] = useViewSelection(repoId, viewId);
  const key = selected[0] ?? "";
  const area = key.slice(0, key.indexOf(":"));
  const path = key.slice(key.indexOf(":") + 1);
  const staged = area === "staged";
  const file = useStatus(repoId).data?.files.find((item) => item.path === path);
  const originalPath = file?.originalPath ?? null;
  const { data, error, isPending, refetch } = useRepoQuery(
    repoId,
    "status",
    ["diff", path, originalPath, staged],
    () => getFileDiff(repoId, { target: { type: staged ? "staged" : "unstaged" }, path, originalPath }),
    { enabled: selected.length === 1 },
  );
  if (selected.length > 1) return <EmptyState title={t("several", { count: selected.length })} />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  return (
    <>
      <PanelHeader title={<FilePath path={path} />} actions={<Badge>{t(`area.${area}`)}</Badge>} />
      {isPending ? (
        <SkeletonRows />
      ) : data?.content.type === "text" ? (
        <DiffLines hunks={data.content.hunks} label={path} />
      ) : (
        <EmptyState title={t("noText")} />
      )}
    </>
  );
}

function DiffLines({ hunks, label }: { hunks: readonly DiffHunk[]; label: string }) {
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable from the keyboard
      tabIndex={0}
      className="min-h-0 flex-1 select-text overflow-auto focus-visible:-outline-offset-2"
    >
      <table className="min-w-full border-collapse font-mono text-sm leading-[1.6] [font-variant-ligatures:none]">
        <tbody>
          {hunks.flatMap(({ oldStart, oldCount, newStart, newCount, heading, lines }) => [
            <tr key={`@${oldStart}:${newStart}`} className="bg-sunken text-subtle">
              <td colSpan={3} />
              <td className="whitespace-pre py-0 pr-6 pl-2">
                @@ -{oldStart},{oldCount} +{newStart},{newCount} @@ {heading}
              </td>
            </tr>,
            ...lines.map((line) => (
              <tr
                key={`${line.oldLine}:${line.newLine}`}
                className={cn(
                  line.kind === "added" && "bg-added-soft",
                  line.kind === "deleted" && "bg-removed-soft",
                )}
              >
                <td className="tabular w-px select-none whitespace-nowrap pr-2 pl-3 text-right text-subtle text-xs">
                  {line.oldLine}
                </td>
                <td className="tabular w-px select-none whitespace-nowrap px-2 text-right text-subtle text-xs">
                  {line.newLine}
                </td>
                <td
                  className={cn(
                    "w-px select-none pl-1 font-semibold",
                    line.kind === "added" && "text-added",
                    line.kind === "deleted" && "text-removed",
                  )}
                >
                  {line.kind === "added" ? "+" : line.kind === "deleted" ? "−" : ""}
                </td>
                <td className="whitespace-pre py-0 pr-6 pl-2">{line.text || " "}</td>
              </tr>
            )),
          ])}
        </tbody>
      </table>
    </section>
  );
}
