import {
  ChevronRight,
  Copy,
  EllipsisVertical,
  FileClock,
  FileQuestion,
  FileWarning,
  Folder,
  PackageOpen,
  Pointer,
  ScrollText,
  SquarePen,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BlobContent } from "@/bindings/BlobContent";
import type { RepoPath } from "@/bindings/RepoPath";
import {
  Banner,
  Button,
  displayPath,
  EmptyState,
  IconButton,
  Menu,
  PanelHeader,
  Segmented,
  SkeletonRows,
} from "@/components";
import { CodeLines, type CodeLinesHandle, QueryError, revisionName, splitLines } from "@/components/code";
import { formatBytes, toImageBlob } from "@/components/diff/images";
import { reportError, targetMenuEntries, type ViewProps } from "@/extensions";
import { openBlame } from "@/extensions/links";
import { getAttributes, getSides, openFileInEditor, readFile } from "@/ipc/files";
import { useRepoQuery } from "@/ipc/queries";
import type { RepoId } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { ancestorsOf, type Entry, parentOf } from "./entries";
import { copyPath, fileTarget } from "./menu";
import { useFiles, useFilesStore } from "./store";
import { useTree, useWorktreeStatus } from "./useTree";

/** Read when the user insists on a file above the usual limit. */
const LARGE = 40 * 1024 * 1024;

export default function FileView({ repoId, viewId }: ViewProps) {
  const [selection] = useViewSelection(repoId, viewId);
  const path = selection.at(-1);
  if (path === undefined) return <NoFile />;
  return <Selected key={path} repoId={repoId} viewId={viewId} path={path} />;
}

export function NoFile() {
  const { t } = useTranslation("files");
  return (
    <EmptyState
      icon={Pointer}
      title={t("choose")}
      description={t("chooseHelp")}
      guidance={t("chooseGuidance")}
    />
  );
}

function Selected({ repoId, viewId, path }: { repoId: RepoId; viewId: string; path: RepoPath }) {
  const { t } = useTranslation("files");
  const { revision } = useFiles(repoId);
  const open = useMemo(() => ancestorsOf(path), [path]);
  const { folders, error, retry } = useTree(repoId, revision, open);
  const siblings = folders.get(parentOf(path) ?? "");
  const entry = siblings?.find((item) => item.path === path);

  if (entry && entry.kind !== "directory" && entry.kind !== "submodule") {
    return <FileContent repoId={repoId} viewId={viewId} revision={revision} entry={entry} />;
  }
  return (
    <>
      <PanelHeader title={displayPath(path.slice(path.lastIndexOf("/") + 1))} />
      <Breadcrumbs repoId={repoId} viewId={viewId} path={path} />
      {error ? (
        <QueryError error={error} onRetry={retry} />
      ) : !siblings ? (
        <SkeletonRows />
      ) : !entry ? (
        <EmptyState
          icon={FileQuestion}
          title={t("missing")}
          description={t("missingHelp", {
            revision: revision === null ? t("worktree") : revisionName(revision),
          })}
        />
      ) : entry.kind === "submodule" ? (
        <EmptyState
          icon={PackageOpen}
          title={t("submodule")}
          description={t("submoduleHelp", { oid: entry.oid.slice(0, 8) })}
        />
      ) : (
        <EmptyState icon={Folder} title={t("folder")} description={t("folderHelp")} />
      )}
    </>
  );
}

function Breadcrumbs({ repoId, viewId, path }: { repoId: RepoId; viewId: string; path: RepoPath }) {
  const { t } = useTranslation("files");
  const [, setSelection] = useViewSelection(repoId, viewId);
  const set = useFilesStore((state) => state.set);
  const { expanded } = useFiles(repoId);
  const folders = ancestorsOf(path);
  const show = (folder: RepoPath) => {
    set(repoId, { expanded: [...new Set([...expanded, ...ancestorsOf(folder), folder])], filter: "" });
    setSelection([folder]);
  };
  return (
    <nav
      aria-label={t("breadcrumbs")}
      className="shrink-0 border-line border-b px-pad py-1.5 text-sm compact:py-0.5"
    >
      <ol className="flex flex-wrap items-center gap-x-0.5">
        <li>
          <button
            type="button"
            className="rounded px-1 text-accent-text hover:bg-hover"
            onClick={() => setSelection([])}
          >
            {t("root")}
          </button>
        </li>
        {[...folders, path].map((part) => {
          const name = displayPath(part.slice(part.lastIndexOf("/") + 1));
          return (
            <li key={part} className="flex min-w-0 items-center gap-0.5">
              <ChevronRight className="size-3.5 shrink-0 text-subtle" aria-hidden />
              {part === path ? (
                <span aria-current="page" className="truncate px-1 font-medium">
                  {name}
                </span>
              ) : (
                <button
                  type="button"
                  className="truncate rounded px-1 text-accent-text hover:bg-hover"
                  onClick={() => show(part)}
                >
                  {name}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** The content of the file as this version has it. */
function useContent(repoId: RepoId, revision: string | null, entry: Entry, maxBytes: number | undefined) {
  const status = useWorktreeStatus(repoId, revision === null);
  const record = status.data?.files.find((file) => file.path === entry.path && file.kind !== "ignored");
  return useRepoQuery(
    repoId,
    revision === null ? "status" : "refs",
    ["files", "content", revision, entry.path, maxBytes ?? null, record ?? null],
    async (): Promise<BlobContent | null> => {
      if (revision !== null) return readFile(repoId, revision, entry.path, maxBytes);
      // Unchanged files are the same on disk as in the last commit.
      if (!record) return readFile(repoId, "HEAD", entry.path, maxBytes);
      const onDisk = record.kind !== "tracked" || record.unstaged !== null;
      const sides = await getSides(
        repoId,
        { type: onDisk ? "unstaged" : "staged" },
        entry.path,
        record.originalPath,
      );
      return sides?.new ?? null;
    },
    { enabled: revision !== null || status.data !== undefined },
  );
}

function FileContent({
  repoId,
  viewId,
  revision,
  entry,
}: {
  repoId: RepoId;
  viewId: string;
  revision: string | null;
  entry: Entry;
}) {
  const { t, i18n } = useTranslation("files");
  const { path } = entry;
  const [isLarge, setLarge] = useState(false);
  const content = useContent(repoId, revision, entry, isLarge ? LARGE : undefined);
  const data = content.data;
  const isNew = entry.mark === "untracked" || entry.mark === "added";
  const target = fileTarget(repoId, revision, entry);
  // The history of the file belongs to another feature: its menu entry is used as the button.
  const history = targetMenuEntries("file", target).find(
    (item) => "id" in item && item.id === "history.fileHistory",
  );
  const name = displayPath(entry.name);
  const lineCount = data?.data.type === "text" ? splitLines(data.data.text).length : null;

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={name}
        actions={
          <>
            {!isNew && (
              <>
                {/* The word goes when the name of the file would be cut. */}
                <Button
                  size="sm"
                  variant="ghost"
                  icon={ScrollText}
                  className="@max-[520px]:hidden"
                  onClick={() => openBlame(repoId, { path, revision })}
                >
                  {t("blame")}
                </Button>
                <IconButton
                  icon={ScrollText}
                  size="sm"
                  className="@min-[520px]:hidden"
                  label={t("blame")}
                  onClick={() => openBlame(repoId, { path, revision })}
                />
              </>
            )}
            {history && "onSelect" in history && !isNew && (
              <IconButton
                icon={FileClock}
                size="sm"
                label={history.label}
                onClick={() => history.onSelect?.()}
              />
            )}
            <IconButton icon={Copy} size="sm" label={t("copyPath")} onClick={() => void copyPath(path)} />
            {revision === null && (
              <IconButton
                icon={SquarePen}
                size="sm"
                label={t("openEditor")}
                onClick={() =>
                  void openFileInEditor(repoId, path).catch((failure) => reportError(failure, repoId))
                }
              />
            )}
            <Menu
              align="end"
              trigger={
                <IconButton icon={EllipsisVertical} size="sm" label={t("moreActions")} tooltip={false} />
              }
              entries={() => targetMenuEntries("file", target)}
            />
          </>
        }
      />
      <Breadcrumbs repoId={repoId} viewId={viewId} path={path} />
      <p className="flex shrink-0 flex-wrap gap-x-3 px-pad py-1 text-subtle text-xs compact:py-0.5">
        <span>
          {revision === null ? t("worktree") : t("atRevision", { revision: revisionName(revision) })}
        </span>
        {data && <span>{formatBytes(data.size, i18n.language)}</span>}
        {lineCount !== null && <span>{t("lineCount", { count: lineCount })}</span>}
        {entry.kind === "executable" && <span>{t("kind.executable")}</span>}
      </p>
      <div className="flex min-h-0 flex-1 flex-col border-line border-t">
        {content.error ? (
          <QueryError error={content.error} onRetry={() => void content.refetch()} />
        ) : content.isPending ? (
          <SkeletonRows />
        ) : !data ? (
          <EmptyState icon={FileQuestion} title={t("unreadable")} />
        ) : (
          <Viewer
            repoId={repoId}
            entry={entry}
            content={data}
            onReadAnyway={isLarge || data.size > LARGE ? undefined : () => setLarge(true)}
          />
        )}
      </div>
      <Attributes repoId={repoId} revision={revision} path={path} />
    </div>
  );
}

function Viewer({
  repoId,
  entry,
  content,
  onReadAnyway,
}: {
  repoId: RepoId;
  entry: Entry;
  content: BlobContent;
  onReadAnyway: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation("files");
  const { data, mime } = content;
  const [asSource, setAsSource] = useState(false);
  const isImage = mime.startsWith("image/");

  if (data.type === "tooLarge") {
    return (
      <EmptyState
        icon={FileWarning}
        title={t("tooLarge")}
        description={t("tooLargeHelp", { size: formatBytes(content.size, i18n.language) })}
        actions={onReadAnyway && <Button onClick={onReadAnyway}>{t("readAnyway")}</Button>}
      />
    );
  }
  if (data.type === "binary" && !isImage) {
    return (
      <EmptyState icon={FileWarning} title={t("binary")} description={t("binaryHelp", { type: mime })} />
    );
  }
  const isSvg = data.type === "text" && isImage;
  return (
    <>
      {data.type === "text" && data.lossy && <Banner tone="warning" title={t("lossy")} />}
      {content.isLfsPointer && <Banner title={t("lfs")}>{t("lfsHelp")}</Banner>}
      {entry.kind === "symlink" && <Banner title={t("symlink")}>{t("symlinkHelp")}</Banner>}
      {isSvg && (
        <Segmented
          className="m-2 self-start"
          label={t("display")}
          value={asSource ? "source" : "image"}
          onValueChange={(value) => setAsSource(value === "source")}
          options={[
            { value: "image", label: t("image") },
            { value: "source", label: t("source") },
          ]}
        />
      )}
      {data.type === "binary" || (isSvg && !asSource) ? (
        <Picture content={content} name={displayPath(entry.name)} />
      ) : data.text === "" ? (
        <EmptyState title={t("emptyFile")} />
      ) : (
        <Source repoId={repoId} path={entry.path} text={data.text} />
      )}
    </>
  );
}

function Picture({ content, name }: { content: BlobContent; name: string }) {
  const { t } = useTranslation("files");
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const blob = toImageBlob(content);
    if (!blob) return;
    const made = URL.createObjectURL?.(blob);
    setUrl(made);
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [content]);
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-pad">
      <img
        src={url}
        alt={t("imageOf", { name })}
        className="checkerboard max-h-full max-w-full object-contain"
      />
    </div>
  );
}

function Source({ repoId, path, text }: { repoId: RepoId; path: RepoPath; text: string }) {
  const { t } = useTranslation("files");
  const lines = useMemo(() => splitLines(text), [text]);
  const [active, setActive] = useState(0);
  const handle = useRef<CodeLinesHandle>(null);
  const { target } = useFiles(repoId);
  const set = useFilesStore((state) => state.set);
  useEffect(() => {
    if (target?.path !== path) return;
    handle.current?.reveal(target.line - 1);
    set(repoId, { target: null });
  }, [target, path, repoId, set]);
  return (
    <CodeLines
      handle={handle}
      lines={lines}
      path={path}
      label={t("contentOf", { path: displayPath(path) })}
      active={active}
      onActiveChange={setActive}
    />
  );
}

/** What `.gitattributes` says of the file: folded away, few people need it. */
function Attributes({ repoId, revision, path }: { repoId: RepoId; revision: string | null; path: RepoPath }) {
  const { t } = useTranslation("files");
  const [isOpen, setOpen] = useState(false);
  const query = useRepoQuery(
    repoId,
    "status",
    ["files", "attributes", revision, path],
    () => getAttributes(repoId, [path], revision),
    { enabled: isOpen },
  );
  return (
    <details
      className="shrink-0 border-line border-t text-sm"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer px-pad py-1.5 text-muted hover:text-fg compact:py-0.5">
        {t("attributes.title")}
      </summary>
      <div className="max-h-40 overflow-auto px-pad pb-2">
        {query.error ? (
          <QueryError error={query.error} onRetry={() => void query.refetch()} />
        ) : !query.data ? (
          <p className="text-subtle">{t("loading")}</p>
        ) : query.data.length === 0 ? (
          <p className="text-muted">{t("attributes.none")}</p>
        ) : (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 font-mono">
            {query.data.map(({ name, value }) => (
              <div key={name} className="contents">
                <dt>{name}</dt>
                <dd className="text-muted">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </details>
  );
}
