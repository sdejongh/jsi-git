import { List, ListTree } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChangeKind } from "@/bindings/ChangeKind";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileChange } from "@/bindings/FileChange";
import {
  cn,
  ErrorState,
  FilePath,
  Segmented,
  SkeletonRows,
  type TreeNode,
  VirtualList,
  VirtualTree,
} from "@/components";
import { targetMenuEntries } from "@/extensions";
import { useDiffFiles, useHistoryDiff } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { SimpleDiff } from "./SimpleDiff";
import { useHistory } from "./store";
import { fileTree } from "./tree";

const letters: Record<ChangeKind, [string, string]> = {
  added: ["A", "text-added"],
  modified: ["M", "text-modified"],
  deleted: ["D", "text-removed"],
  renamed: ["R", "text-renamed"],
  copied: ["C", "text-renamed"],
  typeChanged: ["T", "text-modified"],
  unmerged: ["U", "text-conflict"],
};

function Change({ kind }: { kind: ChangeKind }) {
  const { t } = useTranslation("history");
  const [letter, colour] = letters[kind];
  return (
    <span
      title={t(`change.${kind}`)}
      className={cn("w-4 shrink-0 text-center font-semibold text-xs", colour)}
    >
      <span aria-hidden>{letter}</span>
      <span className="sr-only">{t(`change.${kind}`)}</span>
    </span>
  );
}

function Stats({ file }: { file: Pick<FileChange, "additions" | "deletions"> }) {
  const { t } = useTranslation("history");
  if (file.additions === null || file.deletions === null) {
    return <span className="ml-2 shrink-0 text-sm text-subtle">{t("binary")}</span>;
  }
  return (
    <span
      className="tabular ml-2 shrink-0 text-sm"
      title={t("lines", { additions: file.additions, deletions: file.deletions })}
    >
      <span className="text-added">+{file.additions}</span>{" "}
      <span className="text-removed">−{file.deletions}</span>
    </span>
  );
}

const keyOf = (file: FileChange) => file.path;

/** The files of a diff, as a list or a tree, with the diff of the chosen one below. */
export function ChangedFiles({ repoId, target, sha }: { repoId: RepoId; target: DiffTarget; sha: string }) {
  const { t } = useTranslation("history");
  const { data: files, error, refetch } = useDiffFiles(repoId, target);
  const [chosen, setChosen] = useState<string | null>(null);
  const layout = useHistory((state) => state.fileLayout);
  const setLayout = useHistory((state) => state.setFileLayout);
  const mode = useSettings((state) => state.mode);
  const rowHeight = mode === "compact" ? 24 : 32;
  const nodes = useMemo(() => fileTree(files ?? []), [files]);

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!files) return <SkeletonRows count={4} />;
  const file = files.find((item) => item.path === chosen) ?? files[0];
  const additions = files.reduce((sum, item) => sum + (item.additions ?? 0), 0);
  const deletions = files.reduce((sum, item) => sum + (item.deletions ?? 0), 0);
  const menu = (selection: FileChange[]) =>
    targetMenuEntries("file", {
      repoId,
      sha,
      area: "revision",
      files: selection.map((item) => ({
        path: item.path,
        origPath: item.originalPath,
        kind: item.change === "unmerged" ? null : item.change,
      })),
    });
  const listHeight = Math.min(layout === "tree" ? nodes.rows : files.length, 8) * rowHeight + 8;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-pad py-1.5 compact:py-1">
        <span className="min-w-0 truncate text-muted text-sm">
          {t("filesChanged", { count: files.length })}
        </span>
        <Stats file={{ additions, deletions }} />
        <Segmented
          className="ml-auto shrink-0"
          iconOnly
          label={t("layout.label")}
          value={layout}
          onValueChange={setLayout}
          options={[
            { value: "list", label: t("layout.list"), icon: List },
            { value: "tree", label: t("layout.tree"), icon: ListTree },
          ]}
        />
      </div>
      <div className="flex max-h-[45%] shrink-0 flex-col border-line border-b" style={{ height: listHeight }}>
        {layout === "list" ? (
          <VirtualList
            items={files}
            getKey={keyOf}
            getText={keyOf}
            label={t("files")}
            rowHeight={rowHeight}
            selectedKeys={file ? [file.path] : []}
            onSelectionChange={(keys) => setChosen(keys[0] ?? null)}
            contextMenu={menu}
            renderRow={(item) => (
              <>
                <Change kind={item.change} />
                <FilePath path={item.path} className="ml-2 flex-1" />
                <Stats file={item} />
              </>
            )}
          />
        ) : (
          <VirtualTree
            key={sha}
            nodes={nodes.nodes}
            defaultExpandedKeys={nodes.folders}
            label={t("files")}
            rowHeight={rowHeight}
            indent={14}
            selectedKeys={file ? [file.path] : []}
            onSelectionChange={(_, active) => {
              if (files.some((item) => item.path === active)) setChosen(active);
            }}
            contextMenu={(selection: TreeNode<FileChange | null>[]) =>
              menu(selection.flatMap((node) => (node.data ? [node.data] : [])))
            }
            renderRow={(node) =>
              node.data ? (
                <>
                  <Change kind={node.data.change} />
                  <span className="ml-1 min-w-0 flex-1 truncate" title={node.data.path}>
                    {node.data.path.slice(node.data.path.lastIndexOf("/") + 1)}
                  </span>
                  <Stats file={node.data} />
                </>
              ) : (
                <span className="truncate text-muted">{nodes.labels.get(node.key)}</span>
              )
            }
          />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {file && <FileDiffPane repoId={repoId} target={target} file={file} />}
      </div>
    </div>
  );
}

function FileDiffPane({ repoId, target, file }: { repoId: RepoId; target: DiffTarget; file: FileChange }) {
  const { data, error, isPending, refetch } = useHistoryDiff(repoId, target, file.path, file.originalPath);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (isPending) return <SkeletonRows count={4} />;
  return (
    <>
      <p className="sticky left-0 truncate border-line border-b px-pad py-1 font-mono text-muted text-xs">
        {file.originalPath ? `${file.originalPath} → ${file.path}` : file.path}
      </p>
      <SimpleDiff diff={data} />
    </>
  );
}
