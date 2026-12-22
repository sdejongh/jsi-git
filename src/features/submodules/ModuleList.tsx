import { Boxes, FolderGit2, FolderTree, MoreHorizontal, Package, Plus } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  type MenuEntry,
  PanelHeader,
  SkeletonRows,
  type TreeNode,
  VirtualTree,
} from "@/components";
import { targetMenuEntries, type ViewProps } from "@/extensions";
import { usePruneSelection } from "@/extensions/selection";
import { useSubmodules } from "@/ipc/submodule";
import { useSubtreeInstalled, useSubtrees } from "@/ipc/subtree";
import { useViewPreference } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { fetchAll, openAdd, openForeach, openSubmodule, openUpdate, remove, sync, update } from "./actions";
import { isAbsent, type ModuleNode, remarksOf, sectionKey, toNodes } from "./model";
import { openSubtree } from "./subtreeActions";

const textOf = ({ data }: TreeNode<ModuleNode>) =>
  data.type === "submodule" ? data.label : data.type === "subtree" ? data.subtree.prefix : "";

function keysOf(nodes: readonly TreeNode<ModuleNode>[]): string[] {
  return nodes.flatMap((node) => [node.key, ...keysOf(node.children ?? [])]);
}

export default function ModuleList({ repoId, viewId, params }: ViewProps) {
  const { t } = useTranslation("submodules");
  const { data: submodules, error, refetch } = useSubmodules(repoId);
  const subtrees = useSubtrees(repoId).data;
  const hasSubtree = useSubtreeInstalled(repoId).data === true;
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const [closed, setClosed] = useViewPreference<string[]>("submodules.closed", []);
  useEffect(() => {
    if (typeof params.key === "string") setSelected([params.key]);
  }, [params, setSelected]);
  const nodes = useMemo(() => toNodes(submodules ?? [], subtrees ?? []), [submodules, subtrees]);
  const keys = useMemo(
    () => (submodules && subtrees ? keysOf(nodes) : undefined),
    [nodes, submodules, subtrees],
  );
  usePruneSelection(keys, selected, setSelected);

  const remarkText = (data: ModuleNode) =>
    data.type === "submodule"
      ? remarksOf(data.submodule).map(({ key, count }) => t(`state.${key}`, { count: count ?? 0 }))
      : [];
  const describe = ({ data }: TreeNode<ModuleNode>) =>
    data.type === "section"
      ? `${t(`section.${data.id}`)}, ${data.count}`
      : data.type === "subtree"
        ? data.subtree.prefix
        : [data.submodule.path, ...(remarkText(data).length > 0 ? remarkText(data) : [t("state.good")])].join(
            ", ",
          );
  const menuOf = ({ data }: TreeNode<ModuleNode>): readonly MenuEntry[] => {
    if (data.type === "submodule")
      return targetMenuEntries("submodule", { repoId, submodule: data.submodule });
    if (data.type === "subtree") return targetMenuEntries("subtree", { repoId, subtree: data.subtree });
    return [];
  };
  const count = submodules?.filter(({ depth }) => depth === 0).length ?? 0;
  const actions: MenuEntry[] = [
    ...(hasSubtree
      ? [
          { id: "subtree", label: t("subtree.add.open"), onSelect: () => void openSubtree(repoId, "add") },
          { type: "separator" as const, id: "after-add" },
        ]
      : []),
    {
      id: "update",
      label: t("update.openAll"),
      onSelect: () => void openUpdate(repoId),
      disabled: count === 0,
    },
    { id: "fetch", label: t("fetch.open"), onSelect: () => void fetchAll(repoId), disabled: count === 0 },
    { id: "sync", label: t("sync.openAll"), onSelect: () => void sync(repoId, []), disabled: count === 0 },
    {
      id: "foreach",
      label: t("foreach.open"),
      onSelect: () => void openForeach(repoId),
      disabled: count === 0,
    },
  ];
  const absent = submodules?.filter((item) => item.depth === 0 && isAbsent(item)) ?? [];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("title")}
        meta={submodules && <span className="tabular text-sm text-subtle">{count}</span>}
        actions={
          <>
            <Button size="sm" icon={Plus} onClick={() => void openAdd(repoId)}>
              {t("add.open")}
            </Button>
            <Menu
              align="end"
              trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
              entries={actions}
            />
          </>
        }
      />
      {absent.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-line border-b bg-sunken px-pad py-2">
          <p className="min-w-0 flex-1 basis-40 text-sm">{t("someAbsent", { count: absent.length })}</p>
          <Button
            size="sm"
            variant="primary"
            onClick={() =>
              void update(
                repoId,
                absent.map(({ path }) => path),
              )
            }
          >
            {t("download")}
          </Button>
        </div>
      )}
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !submodules || !subtrees ? (
        <SkeletonRows />
      ) : nodes.length === 0 ? (
        <EmptyState
          icon={Boxes}
          title={t("empty")}
          description={t("emptyHelp")}
          actions={
            <>
              <Button variant="primary" icon={Plus} onClick={() => void openAdd(repoId)}>
                {t("add.command")}
              </Button>
              {hasSubtree && (
                <Button icon={FolderTree} onClick={() => void openSubtree(repoId, "add")}>
                  {t("subtree.add.open")}
                </Button>
              )}
            </>
          }
        />
      ) : (
        <VirtualTree
          nodes={nodes}
          label={t("title")}
          indent={14}
          getText={textOf}
          getLabel={describe}
          expandedKeys={keysOf(nodes).filter((key) => !closed.includes(key))}
          onExpandedChange={(open) => setClosed(keysOf(nodes).filter((key) => !open.includes(key)))}
          selectedKeys={selected}
          onSelectionChange={(chosen) =>
            setSelected(chosen.filter((key) => !["submodules", "subtrees"].map(sectionKey).includes(key)))
          }
          onActivate={({ data }) => {
            if (data.type === "submodule" && !isAbsent(data.submodule))
              void openSubmodule(repoId, data.submodule);
          }}
          onDelete={([node]) => {
            if (node?.data.type === "submodule" && node.data.submodule.depth === 0)
              void remove(repoId, node.data.submodule);
          }}
          contextMenu={([node]) => (node ? menuOf(node) : [])}
          renderRow={({ data }) => {
            if (data.type === "section") {
              return (
                <span className="flex min-w-0 flex-1 items-center gap-2 font-semibold text-sm">
                  <span className="truncate">{t(`section.${data.id}`)}</span>
                  <span className="tabular font-normal text-subtle">{data.count}</span>
                </span>
              );
            }
            if (data.type === "subtree") {
              return (
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <FolderTree className="size-icon shrink-0 text-subtle" aria-hidden />
                  <span className="truncate" title={data.subtree.prefix}>
                    {data.subtree.prefix}
                  </span>
                </span>
              );
            }
            const [first] = remarksOf(data.submodule);
            const [label] = remarkText(data);
            const Icon = isAbsent(data.submodule) ? Package : FolderGit2;
            return (
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
                <span
                  className={`min-w-0 flex-1 truncate ${isAbsent(data.submodule) ? "text-muted" : ""}`}
                  title={data.submodule.path}
                >
                  {data.label}
                </span>
                {first && <Badge tone={first.tone}>{label}</Badge>}
              </span>
            );
          }}
        />
      )}
    </div>
  );
}
