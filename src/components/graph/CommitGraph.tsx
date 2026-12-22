import { type KeyboardEvent, memo, type ReactNode, type Ref, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { LogRow } from "@/bindings/LogRow";
import type { StashEntry } from "@/bindings/StashEntry";
import { Avatar } from "@/components/Avatar";
import { CountBadge } from "@/components/Badge";
import { cn } from "@/components/cn";
import { RelativeTime, Sha } from "@/components/Text";
import type { MenuEntry } from "@/components/types";
import { type ListHandle, VirtualList } from "@/components/VirtualList";
import { useDragSource, useDropTarget } from "@/extensions/dnd";
import { Decorations, targetMenuEntries } from "@/extensions/targets";
import type { CommitTarget } from "@/extensions/types";
import type { Branch, RepoId, Tag } from "@/ipc/types";
import { type Mode, useDensity, useSettings } from "@/stores/settings";
import { ColumnHeader } from "./ColumnHeader";
import { fitColumns, type Layout, useColumns } from "./columns";
import { GraphCell, graphWidth, type NodeShape } from "./GraphCell";
import { childOf, type GraphItem, graphItems, laneCount, parentOf } from "./layout";
import { RefBadges } from "./RefBadges";
import { visibleRefCount } from "./refs";
import { useWidth } from "./useWidth";

export interface CommitGraphProps {
  repoId: RepoId;
  /** In the order of the log, as far as loaded. Without `graph` in the rows, only the list is drawn. */
  rows: readonly LogRow[];
  /** Listed above the commit they were made on. */
  stashes?: readonly StashEntry[];
  /** Gives their menu to the badges of these branches, and lets them be dragged and dropped on. */
  branches?: readonly Branch[];
  /** Gives their menu to the badges of these tags. */
  tags?: readonly Tag[];
  /** Names the list for screen readers. */
  label: string;
  selectedKeys: readonly string[];
  /** Ids of commits and stashes, newest first. */
  onSelectionChange: (keys: string[]) => void;
  onActivate?: (item: GraphItem) => void;
  /** More rows can be read. `onLoadMore` is called when the end comes near. */
  hasMore?: boolean;
  onLoadMore?: () => void;
  handle?: Ref<ListHandle>;
  empty?: ReactNode;
}

const laneWidths: Record<Mode, number> = { guided: 16, compact: 10, visual: 18 };
const keyOf = (item: GraphItem) => item.oid;

export const commitTarget = ({ commit }: LogRow): CommitTarget => ({
  sha: commit.oid,
  subject: commit.subject,
  parents: commit.parents,
});

/**
 * The commit graph and the list of commits. Virtualised: only visible rows are drawn, and pages are asked
 * for as the end comes near. Alt with the up and down arrows moves to a child or a parent.
 */
export function CommitGraph({
  repoId,
  rows,
  stashes,
  branches,
  tags,
  label,
  selectedKeys,
  onSelectionChange,
  onActivate,
  hasMore,
  onLoadMore,
  handle,
  empty,
}: CommitGraphProps) {
  const { t, i18n } = useTranslation("history");
  const mode = useSettings((state) => state.mode);
  const height = useDensity().row;
  const hidden = useColumns((state) => state.hidden);
  const widths = useColumns((state) => state.widths);
  const [ref, width] = useWidth();

  const items = useMemo(() => graphItems(rows, stashes), [rows, stashes]);
  const positions = useMemo(() => new Map(items.map((item, i) => [item.oid, i])), [items]);
  const tagMap = useMemo(() => new Map(tags?.map((tag) => [tag.fullName, tag])), [tags]);
  const branchMap = useMemo(() => new Map(branches?.map((branch) => [branch.fullName, branch])), [branches]);
  const lanes = useMemo(() => laneCount(items), [items]);

  const laneWidth = laneWidths[mode];
  const maxLanes = Math.min(18, Math.max(3, Math.floor((width * 0.18) / laneWidth)));
  const graph = lanes > 0 ? graphWidth(lanes, laneWidth, maxLanes) : 0;
  const layout = useMemo(
    () => fitColumns(width, graph, mode, { hidden, widths }),
    [width, graph, mode, hidden, widths],
  );

  const date = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }),
    [i18n.language],
  );
  const describe = (item: GraphItem) => {
    if (item.kind === "stash") {
      return t("graph.stashLabel", { index: item.stash.index, message: item.stash.message });
    }
    const { commit } = item.row;
    const parts = [commit.subject, commit.author.name, date.format(commit.author.time * 1000)];
    if (commit.refs.length > 0) {
      parts.push(t("graph.refsLabel", { names: commit.refs.map((ref) => ref.name).join(", ") }));
    }
    if (commit.parents.length === 2) parts.push(t("graph.merge"));
    if (commit.parents.length > 2) parts.push(t("graph.octopus", { count: commit.parents.length }));
    return parts.join(", ");
  };

  const contextMenu = useCallback(
    (selected: GraphItem[]): MenuEntry[] => {
      const commits = selected.flatMap((item) => (item.kind === "commit" ? [commitTarget(item.row)] : []));
      if (commits.length > 0) return targetMenuEntries("commit", { repoId, commits });
      const [only] = selected;
      if (selected.length !== 1 || only?.kind !== "stash") return [];
      return targetMenuEntries("stash", { repoId, stash: only.stash });
    },
    [repoId],
  );

  /** Dragging one of several selected commits takes them all. */
  const selection = useMemo(() => {
    const chosen = selectedKeys.flatMap((key) => items[positions.get(key) ?? -1] ?? []);
    return chosen.flatMap((item) => (item.kind === "commit" ? [commitTarget(item.row)] : []));
  }, [selectedKeys, items, positions]);

  const keyTarget = (event: KeyboardEvent, item: GraphItem) => {
    if (!event.altKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return undefined;
    return event.key === "ArrowDown" ? parentOf(positions, item) : childOf(items, positions, item);
  };

  return (
    <div ref={ref} className="flex min-h-0 flex-1 flex-col">
      {items.length > 0 && <ColumnHeader layout={layout} mode={mode} />}
      <VirtualList
        items={items}
        getKey={keyOf}
        getLabel={describe}
        label={label}
        selectionMode="multiple"
        selectedKeys={selectedKeys}
        onSelectionChange={(keys) =>
          onSelectionChange(
            keys.length > 1
              ? [...keys].sort((a, b) => (positions.get(a) ?? 0) - (positions.get(b) ?? 0))
              : keys,
          )
        }
        onActivate={onActivate}
        onEndReached={hasMore ? onLoadMore : undefined}
        keyTarget={keyTarget}
        handle={handle}
        contextMenu={contextMenu}
        empty={empty}
        rowClassName="rounded-none px-0 compact:px-0"
        className="p-0 [scrollbar-gutter:stable] compact:p-0"
        renderRow={(item, { selected }) => (
          <Row
            repoId={repoId}
            item={item}
            layout={layout}
            graph={graph}
            height={height}
            laneWidth={laneWidth}
            maxLanes={maxLanes}
            branches={branchMap}
            tags={tagMap}
            selection={selected && selection.length > 1 ? selection : undefined}
            mode={mode}
          />
        )}
      />
    </div>
  );
}

interface RowProps {
  repoId: RepoId;
  item: GraphItem;
  layout: Layout;
  graph: number;
  height: number;
  laneWidth: number;
  maxLanes: number;
  branches: ReadonlyMap<string, Branch>;
  tags: ReadonlyMap<string, Tag>;
  /** All the selected commits, when this one is among several. */
  selection: CommitTarget[] | undefined;
  mode: Mode;
}

/** Memoised: scrolling draws the list again, not the rows already on screen. */
const Row = memo(function Row({ item, ...props }: RowProps) {
  const { layout, graph, height, laneWidth, maxLanes, mode } = props;
  const parents = item.kind === "commit" ? item.row.commit.parents.length : 1;
  const shape: NodeShape =
    item.kind === "stash" ? "stash" : parents > 2 ? "octopus" : parents > 1 ? "merge" : "commit";
  const time = item.kind === "stash" ? item.stash.time : item.row.commit.author.time;
  const author = item.kind === "commit" ? item.row.commit.author.name : null;
  const isHead = item.kind === "commit" && item.row.commit.refs.some((ref) => ref.isHead);
  const content = (
    <>
      {item.graph && (
        <GraphCell
          graph={item.graph}
          shape={shape}
          isHead={isHead}
          height={height}
          laneWidth={laneWidth}
          maxLanes={maxLanes}
          width={graph}
        />
      )}
      <div className={cn("flex min-w-0 flex-1 items-center gap-2 pr-2", !item.graph && "pl-pad")}>
        {item.kind === "commit" ? (
          <CommitMessage {...props} item={item} merge={parents > 1} />
        ) : (
          <>
            <code className="shrink-0 rounded-[5px] border border-line-control border-dashed px-1 text-muted text-xs">
              stash@{`{${item.stash.index}}`}
            </code>
            <span className="truncate text-muted italic">{item.stash.message}</span>
          </>
        )}
      </div>
      {layout.authorWidth > 0 && (
        <span className="flex shrink-0 items-center gap-2 pl-2" style={{ width: layout.authorWidth }}>
          {author !== null && (
            <>
              <Avatar name={author} size={mode === "compact" ? 16 : 22} />
              {layout.author === "full" && <span className="truncate text-muted text-sm">{author}</span>}
            </>
          )}
        </span>
      )}
      {layout.dateWidth > 0 && (
        <span className="shrink-0 overflow-hidden pl-2" style={{ width: layout.dateWidth }}>
          <RelativeTime value={time * 1000} short className="text-sm text-subtle" />
        </span>
      )}
      {layout.hashWidth > 0 && (
        <span className="shrink-0 overflow-hidden pl-2" style={{ width: layout.hashWidth }}>
          <Sha value={item.oid} className="select-none text-xs" />
        </span>
      )}
      {/* The width of the columns menu in the header. */}
      <span className="w-6 shrink-0" />
    </>
  );
  if (item.kind === "stash") return <div className="flex h-full min-w-0 flex-1 items-center">{content}</div>;
  return (
    <DraggableCommit repoId={props.repoId} row={item.row} selection={props.selection}>
      {content}
    </DraggableCommit>
  );
});

function CommitMessage({
  repoId,
  item,
  layout,
  branches,
  tags,
  merge,
}: Omit<RowProps, "item"> & { item: GraphItem & { kind: "commit" }; merge: boolean }) {
  const { commit } = item.row;
  const narrow = layout.message < 420;
  return (
    <>
      {commit.refs.length > 0 && (
        <span className="flex min-w-0 max-w-[55%] shrink-0 gap-1">
          <RefBadges
            refs={commit.refs}
            max={visibleRefCount(layout.message)}
            color={item.graph?.color}
            repoId={repoId}
            branches={branches}
            tags={tags}
            className={narrow ? "max-w-32" : undefined}
          />
        </span>
      )}
      <span title={commit.subject} className={cn("min-w-0 flex-1 truncate", merge && "text-muted")}>
        {commit.subject}
      </span>
      <Decorations type="commit" target={{ repoId, commits: [commitTarget(item.row)] }} />
    </>
  );
}

/** A row that features can drag, and drop on. */
function DraggableCommit({
  repoId,
  row,
  selection,
  children,
}: Pick<RowProps, "repoId" | "selection"> & { row: LogRow; children: ReactNode }) {
  const { oid, subject } = row.commit;
  const target = { repoId, commits: [commitTarget(row)] };
  const dragged = selection ? { repoId, commits: selection } : target;
  const preview = (
    <>
      <code className="text-muted text-xs">{oid.slice(0, 8)}</code>
      <span className="max-w-56 truncate">{subject}</span>
      {selection && <CountBadge count={selection.length} />}
    </>
  );
  const id = `commit:${oid}`;
  const drag = useDragSource("commit", dragged, { id, preview });
  const drop = useDropTarget("commit", target, { id });
  const { ref: dragRef, ...listeners } = drag.props;
  return (
    <div
      {...listeners}
      ref={(element) => {
        (dragRef as (node: HTMLElement | null) => void)(element);
        (drop.ref as (node: HTMLElement | null) => void)(element);
      }}
      className={cn(
        "flex h-full min-w-0 flex-1 items-center",
        drop.over && "outline-2 outline-focus -outline-offset-2",
        drag.dragging && "opacity-50",
      )}
    >
      {children}
    </div>
  );
}
