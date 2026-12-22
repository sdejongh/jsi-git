import { useDraggable, useDroppable } from "@dnd-kit/core";
import { GitCommitHorizontal, Link2, type LucideIcon, PackageOpen, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { FileChange } from "@/bindings/FileChange";
import { Button, Checkbox, cn, displayPath, FilePath, IconButton } from "@/components";
import { Decorations } from "@/extensions";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { moveRows, toTarget } from "./actions";
import { ChangeIcon } from "./ChangeIcon";
import { type Area, type ChangeNode, type ChangeRow, type Mark, mainMove, marksOf } from "./entries";
import { icons } from "./menu";

/** What a row says while something is dragged over its group. */
export interface RowDropState {
  /** The group under the pointer, when dropping there does something. */
  area: Area | null;
}

/** Keeps a click on a control from also selecting the row. */
const quiet = {
  onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
  onDoubleClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
};

function Zone({
  id,
  area,
  drop,
  children,
  className,
}: {
  id: string;
  area: Area;
  drop: RowDropState;
  children: ReactNode;
  className?: string;
}) {
  const { setNodeRef } = useDroppable({ id: `zone:${id}`, data: { area } });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex min-w-0 flex-1 items-center self-stretch",
        drop.area === area && "bg-accent-soft",
        className,
      )}
    >
      {children}
    </div>
  );
}

const markIcons: Record<Mark, LucideIcon | null> = {
  submodule: PackageOpen,
  nested: PackageOpen,
  symlink: Link2,
  mode: ShieldCheck,
  intent: null,
};

function Marks({ marks, row }: { marks: readonly Mark[]; row: ChangeRow }) {
  const { t } = useTranslation("changes");
  return marks.map((mark) => {
    const Icon = markIcons[mark];
    const isDirtyOnly = mark === "submodule" && row.submodule && !row.submodule.commitChanged;
    const label = t(isDirtyOnly ? "mark.submoduleDirty" : `mark.${mark}`);
    return (
      <span
        key={mark}
        title={t(isDirtyOnly ? "mark.submoduleDirtyHelp" : `mark.${mark}Help`)}
        className="flex shrink-0 items-center gap-1 text-subtle text-xs"
      >
        {Icon && <Icon className="size-3.5" aria-hidden />}
        <span className={cn(Icon && "@max-[420px]:sr-only")}>{label}</span>
      </span>
    );
  });
}

export function FileRow({
  repoId,
  row,
  detail,
  inTree,
  drop,
}: {
  repoId: RepoId;
  row: ChangeRow;
  detail: FileChange | undefined;
  /** The folder is already above. */
  inTree: boolean;
  drop: RowDropState;
}) {
  const { t } = useTranslation("changes");
  const guided = useSettings((state) => state.mode === "guided");
  const {
    attributes: _,
    listeners,
    setNodeRef,
  } = useDraggable({
    id: row.key,
    data: { key: row.key, area: row.area },
    disabled: mainMove(row.area) === null,
  });
  const move = mainMove(row.area);
  const target = toTarget(repoId, [row]);
  const name = inTree ? row.path.replace(/\/$/, "").split("/").at(-1) : row.path;
  const isNew = row.area === "untracked";
  const act = (kind: "stage" | "unstage" | "discard") => () => void moveRows(repoId, kind, [row]);
  return (
    <Zone id={row.key} area={row.area} drop={drop}>
      <div
        ref={setNodeRef}
        {...listeners}
        className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch compact:gap-1.5"
      >
        {guided && move && (
          <span {...quiet} className="flex">
            <Checkbox
              checked={row.area === "staged"}
              onCheckedChange={act(move)}
              tabIndex={-1}
              ariaLabel={t(move === "stage" ? "row.include" : "row.exclude", { path: displayPath(row.path) })}
            />
          </span>
        )}
        <ChangeIcon kind={row.kind} />
        {/* On one line, the new name comes first: it is the one the file has. */}
        <span className="flex min-w-0 flex-1 items-baseline gap-2" title={displayPath(row.path)}>
          <FilePath
            path={name ?? row.path}
            className={cn(
              "min-w-0",
              row.originalPath === null ? "flex-1" : "shrink",
              row.kind === "deleted" && "line-through decoration-subtle/60",
            )}
          />
          {row.originalPath !== null && (
            <span
              className="min-w-0 flex-1 truncate text-sm text-subtle"
              title={t("row.formerly", { path: displayPath(row.originalPath) })}
            >
              ← {displayPath(row.originalPath)}
            </span>
          )}
        </span>
        <Marks marks={marksOf(row, detail)} row={row} />
        {detail && detail.additions !== null && detail.deletions !== null && (
          <span
            className="tabular shrink-0 text-sm @max-[340px]:hidden"
            title={t("diff:lines", { additions: detail.additions, deletions: detail.deletions })}
          >
            {detail.additions > 0 && <span className="text-added">+{detail.additions}</span>}{" "}
            {detail.deletions > 0 && <span className="text-removed">−{detail.deletions}</span>}
          </span>
        )}
        {target && <Decorations type="file" target={target} />}
      </div>
      {move && (
        // The keyboard has Space and Delete for these.
        <span
          {...quiet}
          className="absolute top-1/2 right-1.5 hidden -translate-y-1/2 items-center rounded-control border border-line bg-raised p-px group-hover/row:flex"
        >
          <IconButton
            icon={isNew ? icons.delete : icons.discard}
            size="sm"
            tabIndex={-1}
            label={t(isNew ? "menu.delete" : "menu.discard", { count: 1 })}
            shortcut="delete"
            className="hover:text-danger"
            onClick={act("discard")}
          />
          {!guided && (
            <IconButton
              icon={icons[move]}
              size="sm"
              tabIndex={-1}
              label={t(`menu.${move}`, { count: 1 })}
              shortcut="space"
              onClick={act(move)}
            />
          )}
        </span>
      )}
    </Zone>
  );
}

export function AreaRow({
  repoId,
  area,
  rows,
  drop,
}: {
  repoId: RepoId;
  area: Area;
  rows: readonly ChangeRow[];
  drop: RowDropState;
}) {
  const { t, i18n } = useTranslation("changes");
  const guided = useSettings((state) => state.mode === "guided");
  const move = mainMove(area);
  const isEmpty = rows.length === 0;
  const act = (kind: "stage" | "unstage" | "discard") => () => void moveRows(repoId, kind, rows);
  return (
    <Zone id={area} area={area} drop={drop} className="gap-2">
      <span
        className={cn(
          "min-w-0 truncate font-semibold text-sm",
          area === "conflicted" ? "text-conflict" : area === "staged" ? "text-fg" : "text-muted",
        )}
      >
        {t(`area.${area}`)}
      </span>
      <span className="tabular text-sm text-subtle">{rows.length.toLocaleString(i18n.language)}</span>
      {area === "staged" && isEmpty && (
        <span className="min-w-0 flex-1 truncate text-sm text-subtle">
          {drop.area === "staged" ? t("drop") : t("nothingStaged")}
        </span>
      )}
      {move && !isEmpty && (
        <span {...quiet} className="-mr-1 ml-auto flex shrink-0 items-center">
          <IconButton
            icon={area === "untracked" ? icons.delete : icons.discard}
            size="sm"
            tabIndex={-1}
            label={t(area === "untracked" ? "menu.delete" : "menu.discard", { count: rows.length })}
            className="invisible hover:text-danger group-hover/row:visible"
            onClick={act("discard")}
          />
          {guided ? (
            <Button variant="ghost" size="sm" tabIndex={-1} className="text-accent-text" onClick={act(move)}>
              {t(`all.${move}`)}
            </Button>
          ) : (
            <IconButton
              icon={icons[move]}
              size="sm"
              tabIndex={-1}
              label={t(`all.${move}`)}
              onClick={act(move)}
            />
          )}
        </span>
      )}
    </Zone>
  );
}

export function FolderRow({
  folder,
  drop,
}: {
  folder: Extract<ChangeNode, { type: "folder" }>;
  drop: RowDropState;
}) {
  const { i18n } = useTranslation();
  const {
    attributes: _,
    listeners,
    setNodeRef,
  } = useDraggable({
    id: `folder:${folder.area}:${folder.path}`,
    data: { key: `folder:${folder.area}:${folder.path}`, area: folder.area },
    disabled: mainMove(folder.area) === null,
  });
  return (
    <Zone id={`folder:${folder.area}:${folder.path}`} area={folder.area} drop={drop}>
      <span ref={setNodeRef} {...listeners} className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        <span className="truncate text-muted">{displayPath(folder.label)}</span>
        <span className="tabular text-sm text-subtle">{folder.count.toLocaleString(i18n.language)}</span>
      </span>
    </Zone>
  );
}

/** Shown under the pointer while dragging. */
export function DragPreview({ rows }: { rows: readonly ChangeRow[] }) {
  const { t } = useTranslation("changes");
  const [first] = rows;
  if (!first) return null;
  return (
    <span className="inline-flex max-w-72 items-center gap-2 rounded-control border border-focus bg-raised px-3 py-1.5 shadow-raised">
      {rows.length === 1 ? (
        <>
          <ChangeIcon kind={first.kind} />
          <span className="truncate">{displayPath(first.path.split("/").filter(Boolean).at(-1) ?? "")}</span>
        </>
      ) : (
        <>
          <GitCommitHorizontal className="size-icon text-muted" aria-hidden />
          {t("files", { count: rows.length })}
        </>
      )}
    </span>
  );
}
