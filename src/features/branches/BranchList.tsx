import type { TFunction } from "i18next";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Cloud,
  CloudOff,
  Folder,
  FolderOpen,
  GitBranch,
  GitMerge,
  Layers,
  Monitor,
  Plus,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  cn,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  type MenuEntry,
  PanelHeader,
  RelativeTime,
  SearchInput,
  SkeletonRows,
  type TreeNode,
  VirtualTree,
} from "@/components";
import { laneIndexOf } from "@/components/Avatar";
import { Decorations, targetMenuEntries, useDragSource, useDropTarget, type ViewProps } from "@/extensions";
import { usePruneSelection } from "@/extensions/selection";
import { useBranches, useMergedBranches } from "@/ipc/branch";
import type { Branch, RepoId } from "@/ipc/types";
import { useSettings, useViewPreference } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { deleteSelection, goTo, openCreate, openDeleteMerged } from "./actions";
import {
  type BranchNode,
  branchesOf,
  type Layout,
  mainBranch,
  matches,
  openableKeys,
  type Show,
  type Sort,
  sortBranches,
  toTree,
  unique,
} from "./model";

const sorts: Sort[] = ["name", "date", "position"];
const shows: Show[] = ["all", "merged", "unmerged", "gone", "unpublished", "behind"];
/** Lanes of the graph, as text colours. Written out because Tailwind reads class names from the source. */
const laneText = [
  "visual:text-lane-1",
  "visual:text-lane-2",
  "visual:text-lane-3",
  "visual:text-lane-4",
  "visual:text-lane-5",
  "visual:text-lane-6",
  "visual:text-lane-7",
  "visual:text-lane-8",
];

export default function BranchList({ repoId, viewId, params }: ViewProps) {
  const { t } = useTranslation("branches");
  const { data: branches, error, refetch } = useBranches(repoId);
  const main = mainBranch(branches ?? []);
  const { data: mergedNames } = useMergedBranches(repoId, main?.fullName ?? null);
  const merged = useMemo(() => {
    const names = new Set(mergedNames);
    // Saying that the reference is merged into itself helps nobody.
    for (const branch of branches ?? [])
      if (branch.shortName === main?.shortName) names.delete(branch.fullName);
    return names;
  }, [mergedNames, branches, main?.shortName]);

  const [text, setText] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [sort, setSort] = useViewPreference<Sort>("branches.sort", "name");
  const [layout, setLayout] = useViewPreference<Layout>("branches.layout", "folders");
  const [closed, setClosed] = useState<readonly string[]>([]);
  const [selected, setSelected] = useViewSelection(repoId, viewId);

  useEffect(() => {
    if (typeof params.name === "string") setSelected([params.name]);
  }, [params, setSelected]);

  usePruneSelection(
    useMemo(() => branches?.map((branch) => branch.fullName), [branches]),
    selected,
    setSelected,
  );

  const filtered = text.trim() !== "" || show !== "all";
  const nodes = useMemo(() => {
    const kept = (branches ?? []).filter((branch) => matches(branch, { text, show, merged }));
    return toTree(sortBranches(kept, sort), layout);
  }, [branches, text, show, merged, sort, layout]);
  const openable = useMemo(() => openableKeys(nodes), [nodes]);
  // What is found must be seen, even in a folder that was closed.
  const expanded = filtered ? openable : openable.filter((key) => !closed.includes(key));
  const known = new Set(branches?.map((branch) => branch.fullName));

  const toggle = (key: string) =>
    setClosed(closed.includes(key) ? closed.filter((item) => item !== key) : [...closed, key]);
  const menu = (chosen: TreeNode<BranchNode>[]) => {
    const targets = unique(chosen.flatMap(branchesOf));
    const [only] = targets;
    if (!only) return [];
    return targets.length === 1
      ? targetMenuEntries("branch", { repoId, branch: only })
      : targetMenuEntries("branches", { repoId, branches: targets });
  };
  const options: MenuEntry[] = [
    { type: "label", id: "sort", label: t("sort.label") },
    ...sorts.map(
      (value): MenuEntry => ({
        id: value,
        label: t(`sort.${value}`),
        checked: sort === value,
        onSelect: () => setSort(value),
      }),
    ),
    { type: "separator", id: "after-sort" },
    { type: "label", id: "show", label: t("show.label") },
    ...shows.map(
      (value): MenuEntry => ({
        id: `show-${value}`,
        label: t(`show.${value}`, { name: main?.name }),
        checked: show === value,
        onSelect: () => setShow(value),
      }),
    ),
    { type: "separator", id: "after-show" },
    {
      id: "folders",
      label: t("layout.folders"),
      checked: layout === "folders",
      onSelect: () => setLayout(layout === "folders" ? "flat" : "folders"),
    },
    { type: "separator", id: "after-layout" },
    { id: "clean", label: t("merged.open"), icon: GitMerge, onSelect: () => void openDeleteMerged(repoId) },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("title")}
        meta={
          branches && (
            <span className="tabular text-sm text-subtle">{branches.filter((b) => !b.remote).length}</span>
          )
        }
        actions={
          <Button size="sm" icon={Plus} onClick={() => void openCreate(repoId)}>
            {t("create.open")}
          </Button>
        }
      />
      <div className="flex shrink-0 items-center gap-1.5 px-pad py-2 compact:px-1.5 compact:py-1.5">
        <SearchInput value={text} onValueChange={setText} label={t("search")} className="min-w-0 flex-1" />
        <Menu
          align="end"
          trigger={<IconButton icon={SlidersHorizontal} label={t("options")} pressed={show !== "all"} />}
          entries={options}
        />
      </div>
      {show !== "all" && (
        <div className="flex shrink-0 px-pad pb-2 compact:px-1.5">
          <button
            type="button"
            onClick={() => setShow("all")}
            className="flex min-w-0 items-center gap-1.5 rounded-full bg-accent-soft py-0.5 pr-2 pl-3 text-accent-text text-sm hover:underline"
          >
            <span className="truncate">{t(`show.${show}`, { name: main?.name })}</span>
            <X className="size-3.5 shrink-0" aria-hidden />
            <span className="sr-only">{t("show.clear")}</span>
          </button>
        </div>
      )}
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !branches ? (
        <SkeletonRows />
      ) : (
        <VirtualTree
          nodes={nodes}
          label={t("title")}
          indent={14}
          selectionMode="multiple"
          getText={({ data }) =>
            data.type === "branch" ? data.label : data.type === "folder" ? data.name : ""
          }
          getLabel={({ data }) => describe(t, data, merged)}
          expandedKeys={expanded}
          onExpandedChange={(keys) => setClosed(openable.filter((key) => !keys.includes(key)))}
          selectedKeys={selected}
          onSelectionChange={(keys) => {
            const own = keys.filter((key) => known.has(key));
            if (own.length > 0 || keys.length === 0) setSelected(own);
          }}
          onActivate={(node) =>
            node.data.type === "branch" ? void goTo(repoId, node.data.branch) : toggle(node.key)
          }
          onDelete={(chosen) => void deleteSelection(repoId, unique(chosen.flatMap(branchesOf)))}
          contextMenu={menu}
          empty={
            <EmptyState
              icon={GitBranch}
              title={filtered ? t("none") : t("empty")}
              guidance={filtered ? undefined : t("emptyHelp")}
            />
          }
          renderRow={(node, { expanded: isOpen }) => (
            <Row repoId={repoId} node={node.data} isOpen={isOpen} merged={merged} mainName={main?.name} />
          )}
        />
      )}
    </div>
  );
}

/** What colours and icons say, in words. */
function describe(t: TFunction<"branches">, data: BranchNode, merged: ReadonlySet<string>): string {
  if (data.type === "section") {
    return `${data.remote ?? t("section.local")}, ${t("count", { count: data.branches.length })}`;
  }
  if (data.type === "folder") return `${data.name}, ${t("count", { count: data.branches.length })}`;
  const { branch } = data;
  return [
    branch.name,
    branch.current && t("state.current"),
    branch.worktree && !branch.current && t("state.worktree", { path: branch.worktree }),
    branch.ahead > 0 && t("state.ahead", { count: branch.ahead }),
    branch.behind > 0 && t("state.behind", { count: branch.behind }),
    branch.upstreamGone && t("state.gone"),
    merged.has(branch.fullName) && t("state.merged"),
    branch.tip.subject,
  ]
    .filter(Boolean)
    .join(", ");
}

interface RowProps {
  repoId: RepoId;
  node: BranchNode;
  isOpen: boolean;
  merged: ReadonlySet<string>;
  mainName: string | undefined;
}

function Row({ repoId, node, isOpen, merged, mainName }: RowProps) {
  const { t } = useTranslation("branches");
  if (node.type === "section") {
    const Icon = node.remote === null ? Monitor : Cloud;
    return (
      <span className="flex min-w-0 flex-1 items-center gap-2 font-semibold text-sm">
        <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
        <span className="truncate">{node.remote ?? t("section.local")}</span>
        <span className="tabular font-normal text-subtle">{node.branches.length}</span>
      </span>
    );
  }
  if (node.type === "folder") {
    const Icon = isOpen ? FolderOpen : Folder;
    return (
      <span className="flex min-w-0 flex-1 items-center gap-2 text-muted">
        <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
        <span className="truncate">{node.name}</span>
        <span className="tabular text-sm text-subtle">{node.branches.length}</span>
      </span>
    );
  }
  return (
    <BranchRow repoId={repoId} label={node.label} branch={node.branch} merged={merged} mainName={mainName} />
  );
}

function BranchRow({
  repoId,
  label,
  branch,
  merged,
  mainName,
}: Omit<RowProps, "node" | "isOpen"> & { label: string; branch: Branch }) {
  const { t } = useTranslation("branches");
  const target = { repoId, branch };
  const lane = laneText[laneIndexOf(branch.shortName)];
  // Only Visual moves branches with the mouse; elsewhere the pointer selects.
  const isVisual = useSettings((state) => state.mode === "visual");
  const preview = (
    <>
      <GitBranch className={cn("size-icon", lane)} aria-hidden />
      {branch.name}
    </>
  );
  const id = `branches:${branch.fullName}`;
  const drag = useDragSource("branch", target, { id, preview, disabled: !isVisual });
  const drop = useDropTarget("branch", target, { id });
  const { ref: dragRef, ...listeners } = drag.props;
  const Icon = branch.current ? Check : branch.remote ? Cloud : GitBranch;
  const isMerged = merged.has(branch.fullName);
  return (
    <span
      {...listeners}
      ref={(element) => {
        (dragRef as (node: HTMLElement | null) => void)(element);
        (drop.ref as (node: HTMLElement | null) => void)(element);
      }}
      className={cn(
        "@container flex h-full min-w-0 flex-1 items-center gap-2 rounded-control",
        drop.accepts && "outline-1 outline-line-control outline-dashed -outline-offset-2",
        drop.over && "bg-selected outline-2 outline-focus outline-solid",
        drag.dragging && "opacity-50",
      )}
    >
      <Icon
        className={cn("size-icon shrink-0", branch.current ? "text-accent-text" : cn("text-subtle", lane))}
        strokeWidth={branch.current ? 3 : 2}
        aria-hidden
      />
      <span
        className={cn("min-w-0 truncate", branch.current && "font-semibold", isMerged && "text-muted")}
        title={`${branch.name}\n${branch.tip.subject}`}
      >
        {label}
      </span>
      {isMerged && (
        <GitMerge className="size-3.5 shrink-0 text-subtle" aria-hidden>
          <title>{t("state.mergedInto", { name: mainName })}</title>
        </GitMerge>
      )}
      {branch.worktree && !branch.current && (
        <Layers className="size-3.5 shrink-0 text-subtle" aria-hidden>
          <title>{t("state.worktree", { path: branch.worktree })}</title>
        </Layers>
      )}
      {branch.upstreamGone && (
        <CloudOff className="size-3.5 shrink-0 text-modified" aria-hidden>
          <title>{t("state.gone")}</title>
        </CloudOff>
      )}
      <Decorations type="branch" target={target} />
      <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
        {(branch.ahead > 0 || branch.behind > 0) && (
          <span className="tabular flex items-center gap-1.5 text-muted text-sm">
            {branch.behind > 0 && (
              <span className="flex items-center" title={t("state.behind", { count: branch.behind })}>
                <ArrowDown className="size-3" aria-hidden />
                {branch.behind}
              </span>
            )}
            {branch.ahead > 0 && (
              <span className="flex items-center" title={t("state.ahead", { count: branch.ahead })}>
                <ArrowUp className="size-3" aria-hidden />
                {branch.ahead}
              </span>
            )}
          </span>
        )}
        <span className="@2xl:block hidden w-[38cqw] truncate text-muted text-sm">{branch.tip.subject}</span>
        <RelativeTime value={branch.tip.time * 1000} short className="w-14 text-right text-sm text-subtle" />
      </span>
    </span>
  );
}
