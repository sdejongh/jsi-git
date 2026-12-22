import i18n from "i18next";
import {
  EllipsisVertical,
  Eye,
  FileCheck2,
  Files,
  GitCompareArrows,
  PackageOpen,
  RefreshCw,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DiffOptions } from "@/bindings/DiffOptions";
import type { PartialChange } from "@/bindings/PartialChange";
import {
  Banner,
  Button,
  type ButtonProps,
  cn,
  displayPath,
  EmptyState,
  ErrorState,
  FilePath,
  formatCommand,
  IconButton,
  Menu,
  PanelHeader,
  SkeletonRows,
} from "@/components";
import {
  canCompareImages,
  type DiffAction,
  FileDiffView,
  readContextFrom,
  useDiffOptions,
} from "@/components/diff";
import { runOperation, targetMenuEntries, type ViewProps } from "@/extensions";
import { isErrorKind } from "@/ipc/errorKind";
import { useIgnoreExplanation } from "@/ipc/file";
import { queryClient, repoKey, useRepoQuery } from "@/ipc/queries";
import { discardLines, stageLines, unstageLines } from "@/ipc/stage";
import { type FileToCompare, getDiffSides, getFileDiff } from "@/ipc/status";
import type { RepoId } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { leaveRows, moveRows, selectFile, showChanges, toTarget } from "./actions";
import { type ChangeRow, followSelection, mainMove, movable, rowKey, rowsOfKeys } from "./entries";
import { canResolve, icons, resolveConflict } from "./menu";
import { useChangeRows } from "./useChanges";
import { RuleExplanation } from "./WhyIgnoredDialog";

/** Far beyond what anyone reads, but a limit all the same: the difference is held in memory. */
const EXTENDED_LIMIT = 64 * 1024 * 1024;

/** What changed in the selected file, with the means to choose parts of it. */
export default function FileDiff({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("changes");
  const { rows, isPending } = useChangeRows(repoId);
  const [selected] = useViewSelection(repoId, viewId);
  if (isPending) return <SkeletonRows />;
  const chosen = rowsOfKeys(rows, followSelection(rows, selected));
  const [row] = chosen;
  if (!row) {
    return (
      <>
        <PanelHeader title={t("title")} />
        <EmptyState icon={FileCheck2} title={t("noDifference")} />
      </>
    );
  }
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {chosen.length > 1 ? (
        <SelectionSummary repoId={repoId} rows={chosen} />
      ) : row.area === "hidden" ? (
        <HiddenFile repoId={repoId} row={row} />
      ) : row.area === "ignored" ? (
        <IgnoredFile key={row.key} repoId={repoId} row={row} />
      ) : row.path.endsWith("/") ? (
        <NestedRepository repoId={repoId} row={row} />
      ) : (
        <SelectedFile key={row.key} repoId={repoId} row={row} />
      )}
    </div>
  );
}

/** A button that keeps only its icon where the panel is narrow, the main one last. */
function HeaderButton({
  label,
  isMain = false,
  ...props
}: Omit<ButtonProps, "children" | "size"> & { label: string; isMain?: boolean }) {
  return (
    <Button size="sm" title={label} aria-label={label} {...props}>
      <span className={cn("hidden", isMain ? "@min-[600px]:inline" : "@min-[900px]:inline")}>{label}</span>
    </Button>
  );
}

function FileActions({ repoId, row }: { repoId: RepoId; row: ChangeRow }) {
  const { t } = useTranslation("changes");
  const move = mainMove(row.area);
  const isNew = row.area === "untracked";
  const target = toTarget(repoId, [row]);
  return (
    <>
      {move && (
        <HeaderButton
          variant="ghost"
          icon={isNew ? icons.delete : icons.discard}
          label={t(isNew ? "menu.delete" : "menu.discard", { count: 1 })}
          onClick={() => void moveRows(repoId, "discard", [row])}
        />
      )}
      {move && (
        <HeaderButton
          isMain
          icon={icons[move]}
          label={t(`file.${move}`)}
          onClick={() => void moveRows(repoId, move, [row])}
        />
      )}
      {row.area === "conflicted" && canResolve() && (
        <Button
          size="sm"
          variant="primary"
          icon={GitCompareArrows}
          onClick={() => resolveConflict(repoId, row)}
        >
          {t("resolve")}
        </Button>
      )}
      {target && (
        <Menu
          align="end"
          trigger={<IconButton icon={EllipsisVertical} size="sm" label={t("file.more")} />}
          entries={() => targetMenuEntries("file", target)}
        />
      )}
    </>
  );
}

/** Where the file is, and the way to its other half when it is changed in both places. */
function AreaBadge({ repoId, row }: { repoId: RepoId; row: ChangeRow }) {
  const { t } = useTranslation("changes");
  const other = row.area === "staged" ? "unstaged" : "staged";
  return (
    <span className="flex shrink-0 items-center gap-2 text-sm @max-[460px]:hidden">
      <span className={cn("shrink-0 text-muted", row.isPartial && "@max-[900px]:hidden")}>
        {t(`area.${row.area}`)}
      </span>
      {row.isPartial && (
        <button
          type="button"
          title={t("file.partialHelp")}
          className="rounded text-accent-text underline decoration-1 underline-offset-2 hover:no-underline"
          onClick={() => selectFile(repoId, rowKey(other, row.path))}
        >
          {t(`file.other.${other}`)}
        </button>
      )}
    </span>
  );
}

function SelectedFile({ repoId, row }: { repoId: RepoId; row: ChangeRow }) {
  const { t } = useTranslation("changes");
  const chosen = useDiffOptions();
  const [isExtended, setExtended] = useState(false);
  const [isStale, setStale] = useState(false);
  const options = isExtended ? { ...chosen, maxBytes: EXTENDED_LIMIT } : chosen;
  const file: FileToCompare = {
    target: { type: row.area === "staged" ? "staged" : "unstaged" },
    path: row.path,
    originalPath: row.originalPath,
  };
  const name = ["diff", file, options];
  const { data, error, isPending, refetch } = useRepoQuery(repoId, "status", name, () =>
    getFileDiff(repoId, file, options),
  );
  const sidesName = ["sides", file];
  const readSides = () => getDiffSides(repoId, file);
  const hasImages = !!data && canCompareImages(data);
  const images = useRepoQuery(repoId, "status", sidesName, readSides, { enabled: hasImages });

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (isPending) return <SkeletonRows />;
  if (!data) {
    return (
      <>
        <PanelHeader
          title={<FilePath path={row.path} />}
          actions={<FileActions repoId={repoId} row={row} />}
        />
        <EmptyState icon={FileCheck2} title={t("noDifference")} />
      </>
    );
  }
  const actions = lineActions(repoId, row, {
    onStale: () => setStale(true),
    // Nothing left here: on to the next file.
    onDone: async () => {
      setStale(false);
      const queryKey = repoKey(repoId, "status", ...name);
      await queryClient.refetchQueries({ queryKey, exact: true }, { cancelRefetch: false });
      if (queryClient.getQueryData(queryKey) === null) leaveRows(repoId, [row]);
    },
  });
  return (
    <>
      <FileDiffView
        diff={data}
        options={options as DiffOptions}
        actions={actions}
        meta={<AreaBadge repoId={repoId} row={row} />}
        headerActions={<FileActions repoId={repoId} row={row} />}
        sides={hasImages ? (images.isLoading ? "loading" : (images.data ?? undefined)) : undefined}
        onLoadLarge={isExtended ? undefined : () => setExtended(true)}
        onReadContext={async (range) =>
          readContextFrom(
            await queryClient.fetchQuery({
              queryKey: repoKey(repoId, "status", ...sidesName),
              queryFn: readSides,
            }),
            range,
          )
        }
      />
      {isStale && (
        <Banner
          icon={RefreshCw}
          title={t("stale.title")}
          onDismiss={() => setStale(false)}
          className="border-line border-t"
        >
          {t("stale.help")}
        </Banner>
      )}
    </>
  );
}

const lineCommands = {
  stage: { run: stageLines, title: "changes:run.stagingLines", args: ["apply", "--cached"] },
  unstage: {
    run: unstageLines,
    title: "changes:run.unstagingLines",
    args: ["apply", "--cached", "--reverse"],
  },
  discard: { run: discardLines, title: "changes:run.discardingLines", args: ["apply", "--reverse"] },
} as const;

function lineActions(
  repoId: RepoId,
  row: ChangeRow,
  { onStale, onDone }: { onStale: () => void; onDone: () => Promise<void> },
): DiffAction[] {
  const move = mainMove(row.area);
  if (!move) return [];
  const action = (kind: DiffAction["kind"]): DiffAction => {
    const { run, title, args } = lineCommands[kind];
    return {
      kind,
      onFile: () => moveRows(repoId, kind, [row]),
      onLines: async (change: PartialChange) => {
        const values = { name: displayPath(row.path.split("/").at(-1) ?? row.path) };
        const done = await runOperation({
          repoId,
          title: i18n.t(title, values),
          command: formatCommand(...args),
          run: async () => {
            await run(repoId, change);
            return true;
          },
          success: kind === "discard" ? i18n.t("changes:run.discardedLines", values) : undefined,
          undoable: kind === "discard",
          refresh: kind === "discard" ? ["status", "refs"] : ["status"],
          onError: (error) => {
            const isStale = isErrorKind(error, "staleDiff");
            if (isStale) onStale();
            return isStale;
          },
        });
        if (done) await onDone();
      },
    };
  };
  // What is staged is only unstaged here. Discarding it is an action on the whole file.
  return move === "stage" ? [action("stage"), action("discard")] : [action("unstage")];
}

/* ------------------------------------------------------------ other panels */

function SelectionSummary({ repoId, rows }: { repoId: RepoId; rows: readonly ChangeRow[] }) {
  const { t } = useTranslation("changes");
  const moves = (["stage", "unstage", "discard"] as const).flatMap((move) => {
    const count = movable(rows, move).length;
    return count > 0 ? [{ move, count }] : [];
  });
  const kinds = new Map<string, number>();
  for (const { kind } of rows) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  return (
    <>
      <PanelHeader title={t("files", { count: rows.length })} />
      <EmptyState
        icon={Files}
        title={t("several", { count: rows.length })}
        description={[...kinds].map(([kind, count]) => t(`kindCount.${kind}`, { count })).join(" · ")}
        guidance={t("severalGuidance")}
        actions={moves.map(({ move, count }, i) => (
          <Button
            key={move}
            variant={move === "discard" ? "danger-ghost" : i === 0 ? "primary" : "secondary"}
            icon={icons[move]}
            onClick={() => void moveRows(repoId, move, rows)}
          >
            {t(`menu.${move}`, { count })}
          </Button>
        ))}
      />
    </>
  );
}

function Special({ repoId, row, children }: { repoId: RepoId; row: ChangeRow; children: ReactNode }) {
  return (
    <>
      <PanelHeader title={<FilePath path={row.path} />} actions={<FileActions repoId={repoId} row={row} />} />
      {children}
    </>
  );
}

function HiddenFile({ repoId, row }: { repoId: RepoId; row: ChangeRow }) {
  const { t } = useTranslation("changes");
  return (
    <Special repoId={repoId} row={row}>
      <EmptyState
        icon={Eye}
        title={t("hidden.title")}
        description={t(row.flags?.skipWorktree ? "hidden.skipWorktree" : "hidden.assumeUnchanged")}
        guidance={t("hidden.guidance")}
        actions={
          <Button variant="primary" icon={Eye} onClick={() => void showChanges(repoId, [row])}>
            {t("menu.show", { count: 1 })}
          </Button>
        }
      />
    </Special>
  );
}

function IgnoredFile({ repoId, row }: { repoId: RepoId; row: ChangeRow }) {
  const { t } = useTranslation("changes");
  const { data, error } = useIgnoreExplanation(repoId, row.path);
  if (error) return <ErrorState error={error} />;
  return (
    <Special repoId={repoId} row={row}>
      <EmptyState
        title={t("ignoredTitle")}
        description={t("ignoredHelp")}
        actions={data && <RuleExplanation explanation={data} />}
      />
    </Special>
  );
}

function NestedRepository({ repoId, row }: { repoId: RepoId; row: ChangeRow }) {
  const { t } = useTranslation("changes");
  return (
    <Special repoId={repoId} row={row}>
      <EmptyState
        icon={PackageOpen}
        title={t("nested.title")}
        description={t("nested.help")}
        guidance={t("nested.guidance")}
      />
    </Special>
  );
}
