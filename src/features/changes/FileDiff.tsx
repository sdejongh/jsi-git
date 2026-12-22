import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Badge, cn, EmptyState, ErrorState, FilePath, PanelHeader, SkeletonRows } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRepoQuery } from "@/ipc/queries";
import { getFileDiff } from "@/ipc/status";
import { useViewSelection } from "@/stores/workspace";
import { type DiffLine, parseDiff } from "./parseDiff";

/** A plain unified diff. The diff feature will replace it with the full viewer. */
export default function FileDiff({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("changes");
  const [selected] = useViewSelection(repoId, viewId);
  const key = selected[0] ?? "";
  const area = key.slice(0, key.indexOf(":"));
  const path = key.slice(key.indexOf(":") + 1);
  const staged = area === "staged";
  const { data, error, isPending, refetch } = useRepoQuery(
    repoId,
    "status",
    ["diff", path, staged],
    () => getFileDiff(repoId, path, staged),
    { enabled: selected.length === 1 },
  );
  const lines = useMemo(() => parseDiff(data ?? ""), [data]);
  if (selected.length > 1) return <EmptyState title={t("several", { count: selected.length })} />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  return (
    <>
      <PanelHeader title={<FilePath path={path} />} actions={<Badge>{t(`area.${area}`)}</Badge>} />
      {isPending ? <SkeletonRows /> : <DiffLines lines={lines} label={path} />}
    </>
  );
}

function DiffLines({ lines, label }: { lines: DiffLine[]; label: string }) {
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable from the keyboard
      tabIndex={0}
      className="min-h-0 flex-1 select-text overflow-auto focus-visible:-outline-offset-2"
    >
      <table className="min-w-full border-collapse font-mono text-sm leading-[1.6] [font-variant-ligatures:none]">
        <tbody>
          {lines.map((line) => (
            <tr
              key={line.id}
              className={cn(
                line.type === "added" && "bg-added-soft",
                line.type === "removed" && "bg-removed-soft",
                line.type === "hunk" && "bg-sunken text-subtle",
              )}
            >
              <td className="tabular w-px select-none whitespace-nowrap pr-2 pl-3 text-right text-subtle text-xs">
                {line.oldNumber}
              </td>
              <td className="tabular w-px select-none whitespace-nowrap px-2 text-right text-subtle text-xs">
                {line.newNumber}
              </td>
              <td
                className={cn(
                  "w-px select-none pl-1 font-semibold",
                  line.type === "added" && "text-added",
                  line.type === "removed" && "text-removed",
                )}
              >
                {line.type === "added" ? "+" : line.type === "removed" ? "−" : ""}
              </td>
              <td className="whitespace-pre py-0 pr-6 pl-2">{line.text || " "}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
