import {
  Archive,
  File,
  FileSymlink,
  FileTerminal,
  Folder,
  FolderOpen,
  FolderTree,
  PackageOpen,
  SearchX,
  TextSearch,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { LastChange } from "@/bindings/LastChange";
import type { RepoPath } from "@/bindings/RepoPath";
import type { TreeEntryKind } from "@/bindings/TreeEntryKind";
import {
  Button,
  cn,
  displayPath,
  EmptyState,
  Explain,
  IconButton,
  type IconType,
  type ListHandle,
  type MenuEntry,
  openDialog,
  PanelHeader,
  RelativeTime,
  SearchInput,
  SkeletonRows,
  type TreeNode,
  VirtualList,
  VirtualTree,
} from "@/components";
import { QueryError, RevisionPicker } from "@/components/code";
import type { ViewProps } from "@/extensions";
import { openSearch, useIncomingParams } from "@/extensions/links";
import { useViewSelection } from "@/stores/workspace";
import { ArchiveDialog } from "./ArchiveDialog";
import { ancestorsOf, type Entry, filterEntries, type Mark } from "./entries";
import { filterInputId } from "./ids";
import { fileMenu } from "./menu";
import { useFiles, useFilesStore } from "./store";
import { useLastChanges, useTree } from "./useTree";

/** Beyond this, opening every folder stops: the search of file contents is the better tool. */
const MAX_OPEN_FOLDERS = 500;

const icons: Record<TreeEntryKind, IconType> = {
  directory: Folder,
  file: File,
  executable: FileTerminal,
  symlink: FileSymlink,
  submodule: PackageOpen,
};

const marks: Record<Mark, [string, string]> = {
  added: ["A", "text-added"],
  modified: ["M", "text-modified"],
  renamed: ["R", "text-renamed"],
  untracked: ["?", "text-added"],
  conflicted: ["U", "text-conflict"],
};

type Data = { entry: Entry } | { loading: true };

export default function FilesList({ repoId, viewId, params }: ViewProps) {
  const { t } = useTranslation("files");
  const { revision, expanded, filter, isOpeningAll, target } = useFiles(repoId);
  const set = useFilesStore((state) => state.set);
  const [selection, setSelection] = useViewSelection(repoId, viewId);
  const { folders, error, isPending, retry } = useTree(repoId, revision, expanded);
  const listed = useMemo(() => [...folders.keys()], [folders]);
  const { changes, isReading } = useLastChanges(repoId, revision, listed);
  const handle = useRef<ListHandle>(null);

  useIncomingParams(repoId, viewId, params, (incoming) => {
    const path = typeof incoming.path === "string" ? incoming.path : null;
    const line = typeof incoming.line === "number" ? incoming.line : null;
    const current = useFilesStore.getState().repos[repoId]?.expanded ?? [];
    const open = path === null ? [] : [...ancestorsOf(path), ...(incoming.folder ? [path] : [])];
    set(repoId, {
      ...("revision" in incoming ? { revision: (incoming.revision as string | null) ?? null } : {}),
      expanded: [...new Set([...current, ...open])],
      filter: "",
      target: path !== null && line !== null ? { path, line } : null,
    });
    if (path !== null) setSelection([path]);
  });

  // Scrolls to what another view asked for, once its folder has been read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `folders` says when the row may exist
  useEffect(() => {
    if (target) handle.current?.reveal(target.path);
  }, [target, folders]);

  useEffect(() => {
    if (!isOpeningAll) return;
    const known = new Set(expanded);
    const next = [...folders.values()]
      .flat()
      .filter((entry) => entry.kind === "directory" && !known.has(entry.path))
      .map((entry) => entry.path);
    if (next.length === 0) {
      if (listed.length === expanded.length + 1) set(repoId, { isOpeningAll: false });
    } else if (expanded.length >= MAX_OPEN_FOLDERS) set(repoId, { isOpeningAll: false });
    else set(repoId, { expanded: [...expanded, ...next.slice(0, MAX_OPEN_FOLDERS - expanded.length)] });
  }, [isOpeningAll, folders, listed, expanded, repoId, set]);

  const open = useMemo(() => new Set(expanded), [expanded]);
  const nodes = useMemo(() => {
    const build = (folder: RepoPath | ""): TreeNode<Data>[] =>
      (folders.get(folder) ?? []).map((entry) => ({
        key: entry.path,
        data: { entry },
        children:
          entry.kind !== "directory"
            ? undefined
            : !open.has(entry.path)
              ? []
              : folders.has(entry.path)
                ? build(entry.path)
                : [{ key: `\0\0${entry.path}`, data: { loading: true } }],
      }));
    return build("");
  }, [folders, open]);
  const found = useMemo(() => (filter ? filterEntries(folders, filter) : []), [folders, filter]);

  const menu = useCallback(
    (entries: Entry[]): readonly MenuEntry[] => {
      const [entry] = entries;
      return entry ? fileMenu(repoId, revision, entry) : [];
    },
    [repoId, revision],
  );

  const row = (entry: Entry, isExpanded: boolean, text: string) => (
    <Row entry={entry} expanded={isExpanded} text={text} change={changes.get(entry.path)} />
  );

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("title")}
        meta={isReading && <span className="truncate text-sm text-subtle">{t("readingHistory")}</span>}
        actions={
          <>
            <IconButton
              icon={TextSearch}
              size="sm"
              label={t("searchContents")}
              onClick={() => openSearch(repoId, revision)}
            />
            <IconButton
              icon={Archive}
              size="sm"
              label={t("export.title")}
              onClick={() => void openDialog(<ArchiveDialog repoId={repoId} revision={revision} />)}
            />
          </>
        }
      />
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-line border-b px-pad py-2 compact:gap-1.5 compact:px-1.5 compact:py-1">
        <RevisionPicker
          repoId={repoId}
          value={revision}
          onChange={(next) => set(repoId, { revision: next, target: null })}
          label={t("version")}
          worktree
          className="max-w-full"
        />
        <SearchInput
          id={filterInputId}
          value={filter}
          onValueChange={(value) => set(repoId, { filter: value, ...(value ? {} : { isOpeningAll: false }) })}
          label={t("filter")}
          className="min-w-40 flex-1"
        />
      </div>
      {filter !== "" && (
        <div className="flex shrink-0 items-center gap-2 border-line border-b bg-sunken px-pad py-1.5 text-muted text-sm compact:py-1">
          <p role="status" className="min-w-0 flex-1 text-pretty">
            {isOpeningAll
              ? t("filtering.opening", { count: found.length })
              : t("filtering.loaded", { count: found.length })}
          </p>
          <Button size="sm" loading={isOpeningAll} onClick={() => set(repoId, { isOpeningAll: true })}>
            {t("filtering.openAll")}
          </Button>
        </div>
      )}
      <Explain tipId="files.intro" className="m-pad mb-0">
        {t("intro")}
      </Explain>
      {error ? (
        <QueryError error={error} onRetry={retry} />
      ) : isPending ? (
        <SkeletonRows />
      ) : filter !== "" ? (
        <VirtualList
          items={found}
          getKey={(entry) => entry.path}
          label={t("results")}
          selectedKeys={selection}
          onSelectionChange={setSelection}
          contextMenu={menu}
          empty={<EmptyState icon={SearchX} title={t("filtering.none")} />}
          renderRow={(entry) => row(entry, false, displayPath(entry.path))}
        />
      ) : (
        <VirtualTree<Data>
          nodes={nodes}
          label={t("tree")}
          handle={handle}
          expandedKeys={expanded}
          onExpandedChange={(keys) => set(repoId, { expanded: keys, isOpeningAll: false })}
          selectedKeys={selection}
          onSelectionChange={(keys) => setSelection(keys.filter((key) => !key.startsWith("\0\0")))}
          getText={(node) => ("entry" in node.data ? displayPath(node.data.entry.name) : "")}
          contextMenu={(selected) =>
            menu(selected.flatMap((node) => ("entry" in node.data ? [node.data.entry] : [])))
          }
          empty={<EmptyState icon={FolderTree} title={t("empty")} description={t("emptyHelp")} />}
          renderRow={(node, state) =>
            "entry" in node.data ? (
              row(node.data.entry, state.expanded, displayPath(node.data.entry.name))
            ) : (
              <span className="text-subtle">{t("loading")}</span>
            )
          }
        />
      )}
    </div>
  );
}

function Row({
  entry,
  expanded,
  text,
  change,
}: {
  entry: Entry;
  expanded: boolean;
  text: string;
  change: LastChange | undefined;
}) {
  const { t } = useTranslation("files");
  const Icon = entry.kind === "directory" && expanded ? FolderOpen : icons[entry.kind];
  const mark = entry.mark && marks[entry.mark];
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <Icon
        className={cn("size-icon shrink-0", entry.kind === "directory" ? "text-accent-text" : "text-muted")}
        aria-hidden
      />
      <span className="sr-only">{t(`kind.${entry.kind}`)}</span>
      <span
        className="min-w-0 flex-1 truncate @min-[560px]:w-[42%] @min-[560px]:flex-none"
        title={displayPath(entry.path)}
      >
        {text}
      </span>
      {mark && (
        <span
          className={cn("w-4 shrink-0 text-center font-semibold text-xs", mark[1])}
          title={t(`mark.${entry.mark}`)}
        >
          <span aria-hidden>{mark[0]}</span>
          <span className="sr-only">{t(`mark.${entry.mark}`)}</span>
        </span>
      )}
      {change && (
        <>
          <span
            className="hidden min-w-0 flex-1 truncate text-sm text-subtle @min-[560px]:block"
            title={`${change.subject}\n${change.authorName}`}
          >
            {change.subject}
          </span>
          <RelativeTime
            value={new Date(change.time * 1000).toISOString()}
            short
            className="ml-auto hidden w-16 shrink-0 text-right text-sm text-subtle @min-[360px]:block"
          />
        </>
      )}
    </span>
  );
}
