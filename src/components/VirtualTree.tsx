import { ChevronRight } from "lucide-react";
import { type ReactNode, type Ref, useMemo, useState } from "react";
import { cn } from "./cn";
import type { MenuEntry } from "./types";
import { ListCore, type ListHandle, type RowState } from "./VirtualList";

export interface TreeNode<T> {
  key: string;
  data: T;
  /** An empty array marks a branch without content; undefined marks a leaf. */
  children?: readonly TreeNode<T>[];
}

interface FlatNode<T> {
  node: TreeNode<T>;
  level: number;
  parent: string | null;
}

export interface VirtualTreeProps<T> {
  nodes: readonly TreeNode<T>[];
  renderRow: (node: TreeNode<T>, state: RowState & { level: number; expanded: boolean }) => ReactNode;
  label: string;
  getText?: (node: TreeNode<T>) => string;
  /** Open branches, when the caller owns that state. */
  expandedKeys?: readonly string[];
  defaultExpandedKeys?: readonly string[];
  onExpandedChange?: (keys: string[]) => void;
  selectionMode?: "single" | "multiple";
  selectedKeys?: readonly string[];
  onSelectionChange?: (keys: string[], activeKey: string | null) => void;
  onActivate?: (node: TreeNode<T>) => void;
  onSpace?: (nodes: TreeNode<T>[]) => void;
  /** Delete key. */
  onDelete?: (nodes: TreeNode<T>[]) => void;
  contextMenu?: (nodes: TreeNode<T>[]) => readonly MenuEntry[];
  /** Pixels added per level. Use 0 for a flat list under section titles. */
  indent?: number;
  rowHeight?: number;
  empty?: ReactNode;
  className?: string;
  rowClassName?: string;
  /** Names a row for screen readers, when what it draws does not say it. */
  getLabel?: (node: TreeNode<T>) => string;
  handle?: Ref<ListHandle>;
}

/** Lists the visible rows of a tree, parents before children. */
export function flattenTree<T>(
  nodes: readonly TreeNode<T>[],
  expanded: ReadonlySet<string>,
  level = 1,
  parent: string | null = null,
): FlatNode<T>[] {
  return nodes.flatMap((node) => [
    { node, level, parent },
    ...(node.children && expanded.has(node.key)
      ? flattenTree(node.children, expanded, level + 1, node.key)
      : []),
  ]);
}

const keyOf = <T,>(flat: FlatNode<T>) => flat.node.key;

/** Same keyboard and selection as <VirtualList>, plus Left and Right to close and open branches. */
export function VirtualTree<T>({
  nodes,
  renderRow,
  getText,
  expandedKeys,
  defaultExpandedKeys,
  onExpandedChange,
  onActivate,
  onSpace,
  onDelete,
  getLabel,
  contextMenu,
  indent = 18,
  ...rest
}: VirtualTreeProps<T>) {
  const [own, setOwn] = useState<readonly string[]>(defaultExpandedKeys ?? []);
  const open = useMemo(() => new Set(expandedKeys ?? own), [expandedKeys, own]);
  const flat = useMemo(() => flattenTree(nodes, open), [nodes, open]);

  const toggle = ({ node }: FlatNode<T>, expand: boolean) => {
    const next = new Set(open);
    if (expand) next.add(node.key);
    else next.delete(node.key);
    setOwn([...next]);
    onExpandedChange?.([...next]);
  };

  return (
    <ListCore
      {...rest}
      items={flat}
      getKey={keyOf}
      getText={getText && ((item) => getText(item.node))}
      onActivate={onActivate && ((item) => onActivate(item.node))}
      onSpace={onSpace && ((items) => onSpace(items.map((item) => item.node)))}
      onDelete={onDelete && ((items) => onDelete(items.map((item) => item.node)))}
      getLabel={getLabel && ((item) => getLabel(item.node))}
      contextMenu={contextMenu && ((items) => contextMenu(items.map((item) => item.node)))}
      tree={{
        level: (item) => item.level,
        expanded: ({ node }) => (node.children ? open.has(node.key) : undefined),
        toggle,
        parentKey: (item) => item.parent,
      }}
      renderRow={(item, state) => {
        const expanded = open.has(item.node.key);
        return (
          <div
            className="flex min-w-0 flex-1 items-center gap-1"
            style={{ paddingLeft: (item.level - 1) * indent }}
          >
            {item.node.children ? (
              // biome-ignore lint/a11y/useKeyWithClickEvents: Left and Right do the same from the keyboard
              // biome-ignore lint/a11y/noStaticElementInteractions: pointer shortcut; the row carries aria-expanded
              <span
                className="-ml-1 rounded p-0.5 text-subtle hover:text-fg"
                onClick={(event) => {
                  event.stopPropagation();
                  toggle(item, !expanded);
                }}
              >
                <ChevronRight
                  className={cn("size-3.5 transition-transform duration-100", expanded && "rotate-90")}
                  aria-hidden
                />
              </span>
            ) : (
              <span className="w-3.5 shrink-0" />
            )}
            {renderRow(item.node, { ...state, level: item.level, expanded })}
          </div>
        );
      }}
    />
  );
}
