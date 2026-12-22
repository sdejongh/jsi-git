import { Plus, ShieldCheck, SlidersHorizontal, Tag as TagIcon, TagsIcon, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  type MenuEntry,
  PanelHeader,
  RelativeTime,
  SearchInput,
  SkeletonRows,
  VirtualList,
} from "@/components";
import { openCommit } from "@/components/refs";
import { Decorations, targetMenuEntries, type ViewProps } from "@/extensions";
import { usePruneSelection } from "@/extensions/selection";
import { useTags } from "@/ipc/branch";
import type { Tag } from "@/ipc/types";
import { useViewPreference } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { deleteTags, openCreate, openPush } from "./actions";
import { filterTags, kindOf, type Sort, sortTags } from "./model";

const keyOf = (tag: Tag) => tag.name;
const sorts: Sort[] = ["date", "version", "name"];

export default function TagList({ repoId, viewId, params }: ViewProps) {
  const { t } = useTranslation("tags");
  const { data: tags, error, refetch } = useTags(repoId);
  const [text, setText] = useState("");
  const [sort, setSort] = useViewPreference<Sort>("tags.sort", "date");
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const shown = useMemo(() => sortTags(filterTags(tags ?? [], text), sort), [tags, text, sort]);
  useEffect(() => {
    if (typeof params.name === "string") setSelected([params.name]);
  }, [params, setSelected]);
  usePruneSelection(
    useMemo(() => tags?.map(keyOf), [tags]),
    selected,
    setSelected,
  );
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
    { id: "push", label: t("push.open"), icon: Upload, onSelect: () => void openPush(repoId) },
  ];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("title")}
        meta={tags && <span className="tabular text-sm text-subtle">{tags.length}</span>}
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
          trigger={<IconButton icon={SlidersHorizontal} label={t("options")} />}
          entries={options}
        />
      </div>
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !tags ? (
        <SkeletonRows />
      ) : (
        <VirtualList
          items={shown}
          getKey={keyOf}
          getText={keyOf}
          getLabel={(tag) => `${tag.name}, ${t(`kind.${kindOf(tag)}`)}, ${tag.subject}`}
          label={t("title")}
          selectionMode="multiple"
          selectedKeys={selected}
          onSelectionChange={(keys) => setSelected(keys)}
          onActivate={(tag) => openCommit(repoId, tag.target)}
          onDelete={(chosen) => void deleteTags(repoId, chosen)}
          contextMenu={(chosen) => {
            const [only] = chosen;
            if (!only) return [];
            return chosen.length === 1
              ? targetMenuEntries("tag", { repoId, tag: only })
              : targetMenuEntries("tags", { repoId, tags: chosen });
          }}
          empty={
            <EmptyState
              icon={TagsIcon}
              title={text === "" ? t("empty") : t("none")}
              guidance={text === "" ? t("emptyHelp") : undefined}
            />
          }
          renderRow={(tag) => {
            const kind = kindOf(tag);
            const Icon = kind === "signed" ? ShieldCheck : TagIcon;
            return (
              <span className="@container flex min-w-0 flex-1 items-center">
                <Icon
                  className={
                    kind === "lightweight"
                      ? "size-icon shrink-0 text-subtle"
                      : "size-icon shrink-0 text-muted"
                  }
                  aria-hidden
                >
                  <title>{t(`kind.${kind}`)}</title>
                </Icon>
                <span className="ml-2.5 max-w-[60%] shrink-0 truncate font-medium" title={tag.name}>
                  {tag.name}
                </span>
                <span className="ml-3 min-w-0 flex-1 truncate text-muted text-sm" title={tag.subject}>
                  {tag.subject}
                </span>
                <Decorations type="tag" target={{ repoId, tag }} />
                {tag.time !== null && (
                  <RelativeTime value={tag.time * 1000} short className="ml-3 shrink-0 text-sm text-subtle" />
                )}
              </span>
            );
          }}
        />
      )}
    </div>
  );
}
