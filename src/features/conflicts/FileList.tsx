import { Check, EllipsisVertical, History, RotateCcw } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import type { RepoPath } from "@/bindings/RepoPath";
import {
  FilePath,
  IconButton,
  Menu,
  type MenuEntry,
  openDialog,
  PanelHeader,
  Progress,
  type TreeNode,
  VirtualTree,
} from "@/components";
import { targetMenuEntries } from "@/extensions";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useWorkspace } from "@/stores/workspace";
import { restore, selectFile, takeSide } from "./actions";
import { ConflictIcon, useConflictText } from "./ConflictIcon";
import { displayPath, fileName } from "./model/paths";
import type { OperationInfo } from "./model/sides";
import { sides } from "./model/sides";
import type { SideNames } from "./names";
import { RememberedDialog } from "./RememberedDialog";
import { SideLegend } from "./SideLegend";
import { useDraftProgress } from "./store";

type Row = { group: "open" | "resolved"; count: number } | { file: ConflictedFile } | { resolved: RepoPath };

/** Two lines in Guided and Visual: the name, and why it is in conflict. */
const rowHeights = { guided: 56, compact: 26, visual: 48 };

export interface FileListProps {
  repoId: RepoId;
  files: readonly ConflictedFile[];
  resolved: readonly RepoPath[];
  selected: RepoPath | null;
  info: OperationInfo;
  names: SideNames;
}

export function FileList({ repoId, files, resolved, selected, info, names }: FileListProps) {
  const { t } = useTranslation("conflicts");
  const mode = useSettings((state) => state.mode);
  const collapsed = useWorkspace((state) => state.collapsedSections);
  const toggleSection = useWorkspace((state) => state.toggleSection);
  const total = files.length + resolved.length;
  const progress = t("progress", { done: resolved.length, count: total });

  const nodes = useMemo(() => {
    const groups: TreeNode<Row>[] = [
      {
        key: "group:open",
        data: { group: "open", count: files.length },
        children: files.map((file) => ({ key: file.path, data: { file } })),
      },
      {
        key: "group:resolved",
        data: { group: "resolved", count: resolved.length },
        children: resolved.map((path) => ({ key: path, data: { resolved: path } })),
      },
    ];
    return groups.filter((group) => group.children?.length);
  }, [files, resolved]);
  const groups = nodes.map((node) => node.key);
  const sectionOf = (key: string) => `conflicts.${key}`;
  const expanded = groups.filter((key) => !collapsed.includes(sectionOf(key)));

  const allPaths = files.map((file) => file.path);
  const menu = (): MenuEntry[] => [
    ...sides.map(
      (side): MenuEntry => ({
        id: side,
        label: t("all.take", { count: files.length, name: names[side].short }),
        icon: Check,
        disabled: files.length === 0,
        onSelect: () => void takeSide(repoId, allPaths, side, names[side].short),
      }),
    ),
    { type: "separator", id: "before-restore" },
    {
      id: "restore",
      label: t("all.restore"),
      icon: RotateCcw,
      disabled: total === 0,
      onSelect: () => void restore(repoId, [...allPaths, ...resolved]),
    },
    {
      id: "remembered",
      label: t("remembered.open"),
      icon: History,
      onSelect: () => void openDialog(<RememberedDialog repoId={repoId} />),
    },
  ];

  return (
    <>
      <PanelHeader
        title={t("title")}
        meta={<span className="tabular truncate text-muted text-sm">{progress}</span>}
        actions={
          <Menu
            align="end"
            trigger={<IconButton icon={EllipsisVertical} size="sm" label={t("all.menu")} tooltip={false} />}
            entries={menu}
          />
        }
      />
      <div className="flex shrink-0 flex-col gap-2.5 border-line border-b px-pad py-3 compact:gap-1.5 compact:py-1.5">
        <Progress value={total === 0 ? 0 : (resolved.length / total) * 100} label={progress} />
        <SideLegend info={info} names={names} />
      </div>
      <VirtualTree
        nodes={nodes}
        label={t("title")}
        indent={0}
        rowHeight={rowHeights[mode]}
        expandedKeys={expanded}
        onExpandedChange={(keys) => {
          for (const key of groups) {
            if (expanded.includes(key) !== keys.includes(key)) toggleSection(sectionOf(key));
          }
        }}
        selectedKeys={selected === null ? [] : [selected]}
        onSelectionChange={([key]) => key && !key.startsWith("group:") && selectFile(repoId, key)}
        getText={({ data }) => {
          if ("group" in data) return t(`group.${data.group}`);
          return fileName("file" in data ? data.file.path : data.resolved);
        }}
        contextMenu={([node]) => {
          if (!node || "group" in node.data) return [];
          if ("resolved" in node.data) {
            const path = node.data.resolved;
            return [
              {
                id: "reopen",
                label: t("resolved.reopen"),
                icon: RotateCcw,
                onSelect: () => void restore(repoId, [path]),
              },
            ];
          }
          const { path } = node.data.file;
          const own = sides.map(
            (side): MenuEntry => ({
              id: side,
              label: t("file.takeWhole", { name: names[side].short }),
              icon: Check,
              onSelect: () => void takeSide(repoId, [path], side, names[side].short),
            }),
          );
          const added = targetMenuEntries("file", {
            repoId,
            area: "conflicted",
            files: [{ path, origPath: null, kind: null }],
          });
          return added.length === 0 ? own : [...own, { type: "separator", id: "features" }, ...added];
        }}
        renderRow={({ data }) => {
          if ("group" in data) {
            return (
              <span className="flex items-center gap-2 font-medium text-muted text-sm">
                {t(`group.${data.group}`)}
                <span className="tabular text-subtle">{data.count}</span>
              </span>
            );
          }
          if ("resolved" in data) {
            return (
              <div className="flex min-w-0 flex-1 items-center gap-2.5 compact:gap-1.5">
                <Check className="size-icon shrink-0 text-added" aria-hidden />
                <FilePath path={displayPath(data.resolved)} className="flex-1 text-muted" />
              </div>
            );
          }
          return <OpenFile repoId={repoId} file={data.file} names={names} />;
        }}
      />
    </>
  );
}

function OpenFile({ repoId, file, names }: { repoId: RepoId; file: ConflictedFile; names: SideNames }) {
  const { t } = useTranslation("conflicts");
  const describe = useConflictText();
  const draft = useDraftProgress(repoId, file.path);
  const type = describe(file, names);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5 compact:gap-1.5" title={type}>
      <ConflictIcon file={file} />
      <div className="min-w-0 flex-1">
        <FilePath path={displayPath(file.path)} />
        <div className="truncate text-muted text-sm compact:sr-only">{type}</div>
      </div>
      {draft && draft.total > 0 && (
        <span
          className="tabular shrink-0 text-muted text-xs"
          title={t("draft", { done: draft.chosen, count: draft.total })}
        >
          {draft.chosen}/{draft.total}
        </span>
      )}
    </div>
  );
}
