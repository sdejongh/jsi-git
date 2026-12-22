import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { EllipsisVertical, HelpCircle, List, ListFilter, ListTree, Undo2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CountBadge,
  EmptyState,
  ErrorState,
  Explain,
  IconButton,
  Menu,
  openDialog,
  PanelHeader,
  SearchInput,
  SkeletonRows,
  type TreeNode,
  VirtualTree,
} from "@/components";
import { Slot, type ViewProps } from "@/extensions";
import { useSettings } from "@/stores/settings";
import { useViewSelection, useWorkspace } from "@/stores/workspace";
import { discardAll, moveRows, selectFile, showChanges, shownRows } from "./actions";
import { CleanState } from "./CleanState";
import {
  type Area,
  areas,
  type ChangeNode,
  type ChangeRow,
  filterRows,
  folderKeys,
  followSelection,
  mainMove,
  moveBetween,
  rowsOfKeys,
  toNodes,
} from "./entries";
import { activate, menuFor, resolveConflict } from "./menu";
import { AreaRow, DragPreview, FileRow, FolderRow } from "./Row";
import { useChangesStore } from "./store";
import { useChangeRows, useDetails } from "./useChanges";
import { WhyIgnoredDialog } from "./WhyIgnoredDialog";

/** The filter shows by itself from this number of files on. */
const MANY_FILES = 15;
/** Groups that are closed until asked for. */
const discreet: readonly Area[] = ["hidden", "ignored"];
const none: readonly string[] = [];

type Node = TreeNode<ChangeNode>;
const leaves = (nodes: readonly Node[]): ChangeRow[] =>
  nodes.flatMap(({ data, children }) => (data.type === "file" ? [data.row] : leaves(children ?? [])));

export default function ChangesList({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("changes");
  const { rows, count, error, isPending, refetch } = useChangeRows(repoId);
  const details = useDetails(repoId, count);
  const mode = useSettings((state) => state.mode);
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const collapsed = useWorkspace((state) => state.collapsedSections);
  const toggleSection = useWorkspace((state) => state.toggleSection);
  const layout = useChangesStore((state) => state.layout);
  const filter = useChangesStore((state) => state.filters[repoId] ?? null);
  const closedFolders = useChangesStore((state) => state.closedFolders[repoId] ?? none);
  const { setFilter, setClosedFolders } = useChangesStore.getState();
  const [dragged, setDragged] = useState<readonly ChangeRow[]>([]);
  const [dropArea, setDropArea] = useState<Area | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const shown = useMemo(() => filterRows(rows, filter ?? ""), [rows, filter]);
  const isFiltered = shown !== rows;
  const nodes = useMemo(
    () => toNodes(shown, layout, rows.some((row) => mainMove(row.area) === "stage") ? ["staged"] : []),
    [shown, layout, rows],
  );
  const folders = useMemo(() => folderKeys(nodes), [nodes]);
  const byArea = useMemo(() => {
    const groups = new Map<Area, ChangeRow[]>(areas.map((area) => [area, []]));
    for (const row of shown) groups.get(row.area)?.push(row);
    return groups;
  }, [shown]);
  const ordered = useMemo(() => leaves(nodes), [nodes]);
  useEffect(() => {
    shownRows.set(repoId, ordered);
  }, [repoId, ordered]);

  // Something is always open where the detail is beside the list. In Visual it would cover the canvas.
  useEffect(() => {
    if (isPending) return;
    const followed = followSelection(rows, selected);
    if (followed !== selected) setSelected([...followed]);
    else if (rowsOfKeys(rows, selected).length === 0) {
      const next = mode === "visual" ? null : (ordered.find((row) => !discreet.includes(row.area)) ?? null);
      if (next || selected.length > 0) selectFile(repoId, next?.key ?? null);
    }
  }, [isPending, rows, selected, setSelected, ordered, mode, repoId]);

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;

  const sectionId = (area: Area) => `changes.${area}${discreet.includes(area) ? ".open" : ""}`;
  const isOpen = (area: Area) => collapsed.includes(sectionId(area)) === discreet.includes(area);
  const closed = new Set(closedFolders);
  const expanded = isFiltered
    ? [...areas, ...folders]
    : [...areas.filter(isOpen), ...folders.filter((key) => !closed.has(key))];
  const setExpanded = (keys: string[]) => {
    const open = new Set(keys);
    for (const area of areas) if (isOpen(area) !== open.has(area)) toggleSection(sectionId(area));
    setClosedFolders(
      repoId,
      folders.filter((key) => !open.has(key)),
    );
  };

  const rowsOf = (items: readonly Node[]) =>
    rowsOfKeys(
      shown,
      items.map((item) => item.key),
    );
  const onSpace = (items: Node[]) => {
    const chosen = rowsOf(items);
    const [first] = chosen;
    if (!first) return;
    const move = mainMove(first.area);
    if (move) void moveRows(repoId, move, chosen);
    else if (first.area === "conflicted") resolveConflict(repoId, first);
    else if (first.area === "hidden") void showChanges(repoId, chosen);
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    const { key, area } = active.data.current as { key: string; area: Area };
    const keys = selected.includes(key) ? selected : [key];
    setDragged(rowsOfKeys(shown, keys).filter((row) => mainMove(row.area) === mainMove(area)));
  };
  const from = dragged[0]?.area;
  const endDrag = ({ over }: Partial<DragEndEvent>) => {
    const to = over?.data.current?.area as Area | undefined;
    const move = from && to && moveBetween(from, to);
    if (move) void moveRows(repoId, move, dragged);
    setDragged([]);
    setDropArea(null);
  };

  const isClean = !isPending && count === 0;
  const hasFilter = filter !== null || (count >= MANY_FILES && mode !== "compact");
  const drop = { area: dropArea };

  return (
    <>
      <PanelHeader
        title={t("title")}
        meta={count > 0 && <CountBadge count={count} />}
        actions={
          <>
            {count > 0 && (
              <IconButton
                icon={ListFilter}
                size="sm"
                label={t("filter")}
                shortcut="mod+f"
                pressed={filter !== null}
                onClick={() => setFilter(repoId, filter === null ? "" : null)}
              />
            )}
            <ViewMenu repoId={repoId} canDiscard={count > 0} />
          </>
        }
      />
      {hasFilter && count > 0 && (
        <div className="shrink-0 border-line border-b px-pad py-1.5 compact:py-1">
          <SearchInput
            id={filterId}
            label={t("filter")}
            value={filter ?? ""}
            onValueChange={(value) => setFilter(repoId, value)}
            autoFocus={filter === ""}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !filter) setFilter(repoId, null);
            }}
          />
        </div>
      )}
      {count > 0 && (
        <Explain tipId="changes.staging" className="mx-pad mt-2.5 shrink-0">
          {t("tip")}
        </Explain>
      )}
      {isPending ? (
        <SkeletonRows />
      ) : (
        <>
          {isClean &&
            (mode === "visual" ? (
              <div className="min-h-0 flex-1 overflow-auto">
                <CleanState repoId={repoId} />
              </div>
            ) : (
              rows.length === 0 && <p className="px-pad py-4 text-muted">{t("clean.short")}</p>
            ))}
          {rows.length > 0 && (
            <DndContext
              sensors={sensors}
              collisionDetection={pointerWithin}
              onDragStart={onDragStart}
              onDragOver={({ over }) => {
                const to = over?.data.current?.area as Area | undefined;
                setDropArea(from && to && moveBetween(from, to) ? to : null);
              }}
              onDragCancel={() => endDrag({})}
              onDragEnd={endDrag}
            >
              <div className="@container flex min-h-0 flex-1 flex-col">
                <VirtualTree
                  nodes={nodes}
                  label={t("title")}
                  selectionMode="multiple"
                  indent={layout === "tree" ? 14 : 0}
                  expandedKeys={expanded}
                  onExpandedChange={setExpanded}
                  selectedKeys={selected}
                  onSelectionChange={setSelected}
                  rowClassName="group/row"
                  getText={({ data }) =>
                    data.type === "file"
                      ? (data.row.path.split("/").filter(Boolean).at(-1) ?? "")
                      : data.type === "folder"
                        ? data.label
                        : t(`area.${data.area}`)
                  }
                  onSpace={onSpace}
                  onDelete={(items) => void moveRows(repoId, "discard", rowsOf(items))}
                  onActivate={(node) => {
                    if (node.data.type === "file") activate(repoId, node.data.row);
                    else {
                      const isExpanded = expanded.includes(node.key);
                      setExpanded(
                        isExpanded ? expanded.filter((key) => key !== node.key) : [...expanded, node.key],
                      );
                    }
                  }}
                  contextMenu={(items) => menuFor(repoId, items, rowsOf(items))}
                  empty={
                    isFiltered && (
                      <EmptyState icon={ListFilter} title={t("noMatch")} className="h-auto py-10" />
                    )
                  }
                  renderRow={({ data }) =>
                    data.type === "file" ? (
                      <FileRow
                        repoId={repoId}
                        row={data.row}
                        detail={
                          data.row.area === "staged" || data.row.area === "unstaged"
                            ? details[data.row.area].get(data.row.path)
                            : undefined
                        }
                        inTree={layout === "tree"}
                        drop={drop}
                      />
                    ) : data.type === "folder" ? (
                      <FolderRow folder={data} drop={drop} />
                    ) : (
                      <AreaRow
                        repoId={repoId}
                        area={data.area}
                        rows={byArea.get(data.area) ?? []}
                        drop={drop}
                      />
                    )
                  }
                />
              </div>
              <DragOverlay dropAnimation={null}>
                {dragged.length > 0 && <DragPreview rows={dragged} />}
              </DragOverlay>
            </DndContext>
          )}
          {isClean && rows.length === 0 && mode !== "visual" && <div className="flex-1" />}
        </>
      )}
      <Slot name="changes.footer" repoId={repoId} />
    </>
  );
}

export const filterId = "changes-filter";

function ViewMenu({ repoId, canDiscard }: { repoId: string; canDiscard: boolean }) {
  const { t } = useTranslation("changes");
  const { layout, showIgnored, setLayout, setShowIgnored } = useChangesStore();
  return (
    <Menu
      align="end"
      trigger={<IconButton icon={EllipsisVertical} size="sm" label={t("view.label")} />}
      entries={() => [
        {
          id: "list",
          label: t("view.list"),
          icon: List,
          checked: layout === "list",
          onSelect: () => setLayout("list"),
        },
        {
          id: "tree",
          label: t("view.tree"),
          icon: ListTree,
          checked: layout === "tree",
          onSelect: () => setLayout("tree"),
        },
        { type: "separator", id: "ignored-separator" },
        {
          id: "ignored",
          label: t("view.ignored"),
          checked: showIgnored,
          onSelect: () => setShowIgnored(!showIgnored),
        },
        {
          id: "why",
          label: t("why.command"),
          icon: HelpCircle,
          onSelect: () => void openDialog(<WhyIgnoredDialog repoId={repoId} />),
        },
        ...(canDiscard
          ? [
              { type: "separator" as const, id: "discard-separator" },
              {
                id: "discardAll",
                label: t("menu.discardAll"),
                icon: Undo2,
                danger: true,
                onSelect: () => void discardAll(repoId),
              },
            ]
          : []),
      ]}
    />
  );
}
