import { FileCheck2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChangeKind } from "@/bindings/ChangeKind";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileChange } from "@/bindings/FileChange";
import { targetMenuEntries } from "@/extensions/targets";
import type { RepoId } from "@/ipc/types";
import { useDensity } from "@/stores/settings";
import { Badge } from "../Badge";
import { cn } from "../cn";
import { EmptyState } from "../Feedback";
import { displayPath } from "../path";
import { FilePath } from "../Text";
import { Checkbox } from "../Toggle";
import { VirtualList } from "../VirtualList";
import { type LineNotes, RevisionDiff } from "./RevisionDiff";

const letters: Record<ChangeKind, [letter: string, colour: string]> = {
  added: ["A", "text-added"],
  modified: ["M", "text-modified"],
  deleted: ["D", "text-removed"],
  renamed: ["R", "text-renamed"],
  copied: ["C", "text-renamed"],
  typeChanged: ["T", "text-modified"],
  unmerged: ["U", "text-conflict"],
};

export interface ListedFile {
  file: FileChange;
  /** What to compare to show its changes. */
  target: DiffTarget;
  /** The revision that has the new version, for the menu of the file. */
  sha: string;
  /** A word about it, such as "New". */
  note?: string;
}

export interface RevisionFilesProps {
  repoId: RepoId;
  files: readonly ListedFile[];
  /** Paths with a tick. With `onCheckedChange`, files can be chosen. */
  checked?: ReadonlySet<string>;
  onCheckedChange?: (paths: Set<string>) => void;
  /** The file to show first. */
  initialPath?: string;
  /** Comments on the lines of a file. */
  notesOf?: (file: FileChange) => LineNotes;
  className?: string;
}

const keyOf = ({ file }: ListedFile) => file.path;

/** The files that differ between revisions, with the changes of the chosen one below or beside. */
export function RevisionFiles({
  repoId,
  files,
  checked,
  onCheckedChange,
  initialPath,
  notesOf,
  className,
}: RevisionFilesProps) {
  const { t } = useTranslation("components");
  const rowHeight = Math.min(useDensity().row, 34);
  const [chosen, setChosen] = useState<string | null>(initialPath ?? null);
  const [first] = files;
  if (!first) return <EmptyState icon={FileCheck2} title={t("files.none")} />;
  const shown = files.find((item) => keyOf(item) === chosen) ?? first;
  const toggle = (paths: readonly string[]) => {
    const next = new Set(checked);
    const add = paths.some((path) => !next.has(path));
    for (const path of paths) add ? next.add(path) : next.delete(path);
    onCheckedChange?.(next);
  };
  return (
    <div className={cn("@container flex min-h-0 flex-1 flex-col", className)}>
      <div className="flex min-h-0 flex-1 flex-col @min-[820px]:flex-row">
        <div
          className="flex max-h-[42%] shrink-0 flex-col border-line border-b @min-[820px]:max-h-none @min-[820px]:w-[min(340px,38%)] @min-[820px]:border-r @min-[820px]:border-b-0"
          style={{ height: Math.min(files.length, 7) * rowHeight + 13 }}
          data-files
        >
          <VirtualList
            items={files}
            getKey={keyOf}
            getText={keyOf}
            getLabel={({ file, note }) =>
              [displayPath(file.path), t(`files.change.${file.change}`), note].filter(Boolean).join(", ")
            }
            label={t("files.label")}
            rowHeight={rowHeight}
            selectedKeys={[keyOf(shown)]}
            onSelectionChange={(keys) => setChosen(keys[0] ?? null)}
            onSpace={onCheckedChange && ((items) => toggle(items.map(keyOf)))}
            contextMenu={(selection) =>
              targetMenuEntries("file", {
                repoId,
                sha: selection[0]?.sha ?? first.sha,
                area: "revision",
                files: selection.map(({ file }) => ({
                  path: file.path,
                  originalPath: file.originalPath,
                  kind: file.change === "unmerged" ? null : file.change,
                })),
              })
            }
            renderRow={({ file, note }) => (
              <>
                {onCheckedChange && (
                  // biome-ignore lint/a11y/noStaticElementInteractions: keeps the click from selecting the row
                  <span
                    className="mr-2 inline-flex"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={undefined}
                  >
                    <Checkbox
                      tabIndex={-1}
                      checked={checked?.has(file.path) ?? false}
                      onCheckedChange={() => toggle([file.path])}
                      ariaLabel={t("files.choose", { path: displayPath(file.path) })}
                    />
                  </span>
                )}
                <span
                  title={t(`files.change.${file.change}`)}
                  className={cn("w-4 shrink-0 text-center font-semibold text-xs", letters[file.change][1])}
                  aria-hidden
                >
                  {letters[file.change][0]}
                </span>
                <FilePath path={file.path} className="ml-2 flex-1" />
                {note && <Badge className="ml-2">{note}</Badge>}
                {file.additions !== null && file.deletions !== null ? (
                  <span className="tabular ml-2 shrink-0 text-sm">
                    <span className="text-added">+{file.additions}</span>{" "}
                    <span className="text-removed">−{file.deletions}</span>
                  </span>
                ) : (
                  <span className="ml-2 shrink-0 text-sm text-subtle">{t("files.binary")}</span>
                )}
              </>
            )}
          />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <RevisionDiff
            key={JSON.stringify([shown.target, shown.file.path])}
            repoId={repoId}
            file={{ target: shown.target, path: shown.file.path, originalPath: shown.file.originalPath }}
            notes={notesOf?.(shown.file)}
          />
        </div>
      </div>
    </div>
  );
}
