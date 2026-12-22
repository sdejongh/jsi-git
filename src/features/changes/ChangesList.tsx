import { CircleCheckBig } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  CountBadge,
  EmptyState,
  ErrorState,
  FilePath,
  PanelHeader,
  SkeletonRows,
  type TreeNode,
  VirtualTree,
} from "@/components";
import { Decorations, targetMenuEntries, type ViewProps } from "@/extensions";
import { useStatus } from "@/ipc/status";
import { useSettings } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { ChangeIcon } from "./ChangeIcon";
import { type Area, type ChangeRow, toRows } from "./entries";

type Node = ChangeRow | { area: Area; count: number };
const areas: Area[] = ["conflicted", "staged", "unstaged"];
const isRow = (node: Node): node is ChangeRow => "entry" in node;

export default function ChangesList({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("changes");
  const { data, error, isPending, refetch } = useStatus(repoId);
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const collapsed = useSettings((state) => state.collapsedSections);
  const toggleSection = useSettings((state) => state.toggleSection);
  const rows = useMemo(() => toRows(data?.files ?? []), [data]);
  const nodes = useMemo(
    () =>
      areas.flatMap<TreeNode<Node>>((area) => {
        const own = rows.filter((row) => row.area === area);
        if (own.length === 0) return [];
        return [
          {
            key: area,
            data: { area, count: own.length },
            children: own.map((row) => ({ key: row.key, data: row })),
          },
        ];
      }),
    [rows],
  );
  const expanded = areas.filter((area) => !collapsed.includes(`changes.${area}`));

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  return (
    <>
      <PanelHeader title={t("title")} meta={data && <CountBadge count={data.files.length} />} />
      {isPending ? (
        <SkeletonRows />
      ) : (
        <VirtualTree
          nodes={nodes}
          label={t("title")}
          selectionMode="multiple"
          indent={0}
          expandedKeys={expanded}
          onExpandedChange={(keys) => {
            for (const area of areas)
              if (expanded.includes(area) !== keys.includes(area)) toggleSection(`changes.${area}`);
          }}
          selectedKeys={selected}
          onSelectionChange={(keys) => setSelected(keys.filter((key) => key.includes(":")))}
          getText={({ data: node }) =>
            isRow(node) ? (node.entry.path.split("/").at(-1) ?? "") : t(`area.${node.area}`)
          }
          contextMenu={(items) => {
            const files = items.map((item) => item.data).filter(isRow);
            const [first] = files;
            if (!first) return [];
            return targetMenuEntries("file", {
              repoId,
              area: first.area,
              files: files.map(({ entry, kind }) => ({
                path: entry.path,
                originalPath: entry.originalPath,
                kind,
              })),
            });
          }}
          empty={
            <EmptyState
              icon={CircleCheckBig}
              title={t("clean")}
              description={t("cleanHelp")}
              guidance={t("cleanGuidance")}
            />
          }
          renderRow={({ data: node }) =>
            isRow(node) ? (
              <div className="flex min-w-0 flex-1 items-center gap-2.5 compact:gap-1.5">
                <ChangeIcon kind={node.kind} />
                <FilePath path={node.entry.path} className="flex-1" />
                <Decorations
                  type="file"
                  target={{
                    repoId,
                    area: node.area,
                    files: [
                      { path: node.entry.path, originalPath: node.entry.originalPath, kind: node.kind },
                    ],
                  }}
                />
              </div>
            ) : (
              <span className="flex items-center gap-2 font-medium text-muted text-sm">
                {t(`area.${node.area}`)}
                <span className="tabular text-subtle">{node.count}</span>
              </span>
            )
          }
        />
      )}
    </>
  );
}
