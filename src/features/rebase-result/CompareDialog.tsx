import { ArrowRight, ChevronRight } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RangeDiffEntry } from "@/bindings/RangeDiffEntry";
import type { RangeDiffStatus } from "@/bindings/RangeDiffStatus";
import {
  Badge,
  Button,
  Checkbox,
  CommandPreview,
  cn,
  Dialog,
  EmptyState,
  ErrorState,
  Explain,
  formatCommand,
  SkeletonRows,
  type Tone,
  useDialogHandle,
} from "@/components";
import { useSeriesComparison } from "@/ipc/rebase";
import type { RepoId } from "@/ipc/types";
import type { FinishedRebase } from "@/sequencer/rebases";

const tones: Record<RangeDiffStatus, Tone> = {
  unchanged: "neutral",
  modified: "modified",
  removed: "removed",
  added: "added",
};
const statuses = ["unchanged", "modified", "removed", "added"] as const;

/** The commits of before next to those of after, and what differs between the two versions of each. */
export function CompareDialog({ repoId, record }: { repoId: RepoId; record: FinishedRebase }) {
  const { t } = useTranslation("rebase-result");
  const { open, close } = useDialogHandle();
  const [onlyChanged, setOnlyChanged] = useState(false);
  const { before, after, from, onto, branch } = record;
  const { data, error, refetch } = useSeriesComparison(
    repoId,
    { from, to: before, symmetric: false },
    { from: onto, to: after, symmetric: false },
  );
  const short = (oid: string) => oid.slice(0, 8);
  const shown = data?.filter(({ status }) => !onlyChanged || status !== "unchanged");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      size="lg"
      title={t("title", { branch: branch ?? "HEAD" })}
      footer={
        <Button autoFocus onClick={() => close()}>
          {t("close")}
        </Button>
      }
    >
      <Explain className="mb-3">{t("explain")}</Explain>
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data || !shown ? (
        <SkeletonRows count={5} />
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {statuses.map((status) => {
              const count = data.filter((entry) => entry.status === status).length;
              return (
                count > 0 && (
                  <Badge key={status} tone={tones[status]}>
                    {t(`count.${status}`, { count })}
                  </Badge>
                )
              );
            })}
            <Checkbox
              className="ml-auto"
              checked={onlyChanged}
              onCheckedChange={setOnlyChanged}
              label={t("onlyChanged")}
            />
          </div>
          {shown.length === 0 ? (
            <EmptyState title={t("same")} />
          ) : (
            <ul className="divide-y divide-line rounded-control border border-line">
              {shown.map((entry) => (
                <Entry key={`${entry.old?.oid}-${entry.new?.oid}`} entry={entry} />
              ))}
            </ul>
          )}
        </>
      )}
      <CommandPreview
        className="mt-4"
        command={formatCommand(
          "range-diff",
          `${short(from)}..${short(before)}`,
          `${short(onto)}..${short(after)}`,
        )}
      />
    </Dialog>
  );
}

function Entry({ entry }: { entry: RangeDiffEntry }) {
  const { t } = useTranslation("rebase-result");
  const { status, old, new: now, subject, diff } = entry;
  const [isOpen, setOpen] = useState(false);
  const hasDiff = diff.trim() !== "";
  const id = (side: RangeDiffEntry["old"]) => (
    <code className="w-[4.6rem] shrink-0 text-center text-muted text-xs">
      {side ? side.oid.slice(0, 8) : "–"}
    </code>
  );
  const row = (
    <>
      <ChevronRight
        className={cn(
          "size-4 shrink-0 text-subtle transition-transform",
          isOpen && "rotate-90",
          !hasDiff && "invisible",
        )}
        aria-hidden
      />
      <span className="flex shrink-0 items-center">
        {id(old)}
        <ArrowRight className="size-3.5 text-subtle" aria-hidden />
        {id(now)}
      </span>
      <span className={cn("min-w-0 flex-1 truncate text-left", status === "removed" && "line-through")}>
        {subject}
      </span>
      <Badge tone={tones[status]}>{t(`status.${status}`)}</Badge>
    </>
  );
  const rowClass = "flex min-h-row w-full items-center gap-2 px-2.5";
  return (
    <li>
      {hasDiff ? (
        <button
          type="button"
          aria-expanded={isOpen}
          className={cn(rowClass, "hover:bg-hover")}
          onClick={() => setOpen(!isOpen)}
        >
          {row}
        </button>
      ) : (
        <div className={rowClass}>{row}</div>
      )}
      {isOpen && <PatchDiff text={diff} />}
    </li>
  );
}

/** The first character is the change between the two versions, the second one that of the commit itself. */
function PatchDiff({ text }: { text: string }) {
  return (
    <pre className="max-h-72 select-text overflow-auto border-line border-t bg-sunken py-1.5 font-mono text-xs leading-5">
      {text.split("\n").map((line, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: lines never move
          key={i}
          className={cn(
            "w-max min-w-full px-3",
            line.startsWith("+") && "bg-added-soft text-added",
            line.startsWith("-") && "bg-removed-soft text-removed",
          )}
        >
          {line || " "}
        </div>
      ))}
    </pre>
  );
}
