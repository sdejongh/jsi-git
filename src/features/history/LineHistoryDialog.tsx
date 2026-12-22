import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileDiff } from "@/bindings/FileDiff";
import type { LineRange } from "@/bindings/LineRange";
import type { LineRevision } from "@/bindings/LineRevision";
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  RelativeTime,
  Segmented,
  Sha,
  SkeletonRows,
  useDialogHandle,
  VirtualList,
} from "@/components";
import { FileDiffView } from "@/components/diff";
import { useLineHistory } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";

const keyOf = (entry: LineRevision) => entry.commit.oid;

/** The part of a file that `git log -L` follows, as the viewer reads it. */
function toDiff({ path, originalPath, hunks, commit }: LineRevision): FileDiff {
  return {
    path,
    originalPath,
    change: originalPath === null ? "modified" : "renamed",
    oldMode: "100644",
    newMode: "100644",
    oldOid: null,
    newOid: null,
    content: { type: "text", hunks },
    fingerprint: commit.oid,
    canSelectLines: false,
  };
}

/** How some lines, or a function, came to be what they are (`git log -L`). */
export function LineHistoryDialog({
  repoId,
  path,
  revision,
}: {
  repoId: RepoId;
  path: string;
  revision?: string;
}) {
  const { t } = useTranslation("history");
  const { open, close } = useDialogHandle();
  const [by, setBy] = useState<LineRange["type"]>("lines");
  const [start, setStart] = useState("1");
  const [end, setEnd] = useState("20");
  const [name, setName] = useState("");
  const [range, setRange] = useState<LineRange | null>(null);
  const { data, error, isFetching, refetch } = useLineHistory(repoId, path, range, revision);
  const [chosen, setChosen] = useState<string | null>(null);
  const entry = data?.find((item) => keyOf(item) === chosen) ?? data?.[0];
  const from = Number(start);
  const to = Number(end);
  const valid =
    by === "lines"
      ? Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from
      : name.trim() !== "" && !name.includes(":");
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("lineHistory.title")}
      description={path}
      size="xl"
      onSubmit={() => {
        if (valid) {
          setRange(by === "lines" ? { type: "lines", start: from, end: to } : { type: "function", name });
        }
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("close")}</Button>
          <Button type="submit" variant="primary" disabled={!valid} loading={isFetching}>
            {t("lineHistory.show")}
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-end gap-3">
        <Segmented
          label={t("lineHistory.by")}
          value={by}
          onValueChange={setBy}
          options={[
            { value: "lines", label: t("lineHistory.lines") },
            { value: "function", label: t("lineHistory.function") },
          ]}
        />
        {by === "lines" ? (
          <>
            <Field label={t("lineHistory.start")} className="w-24">
              <Input type="number" min={1} value={start} onChange={(event) => setStart(event.target.value)} />
            </Field>
            <Field label={t("lineHistory.end")} className="w-24">
              <Input type="number" min={1} value={end} onChange={(event) => setEnd(event.target.value)} />
            </Field>
          </>
        ) : (
          <Field label={t("lineHistory.name")} className="min-w-52 flex-1">
            <Input mono value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
        )}
      </div>
      <div className="mt-4 flex h-[max(280px,46vh)] overflow-hidden rounded-control border border-line">
        {error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : range === null ? (
          <EmptyState title={t("lineHistory.ready")} description={t("lineHistory.readyHelp")} />
        ) : !data ? (
          <div className="flex-1">
            <SkeletonRows count={4} />
          </div>
        ) : entry === undefined ? (
          <EmptyState title={t("lineHistory.empty")} />
        ) : (
          <>
            <div className="flex w-[36%] shrink-0 flex-col border-line border-r">
              <VirtualList
                items={data}
                getKey={keyOf}
                getText={(item) => item.commit.subject}
                label={t("lineHistory.title")}
                selectedKeys={[keyOf(entry)]}
                onSelectionChange={(keys) => setChosen(keys[0] ?? null)}
                rowHeight={48}
                renderRow={(item) => (
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="truncate">{item.commit.subject}</p>
                    <p className="flex min-w-0 gap-2 text-subtle text-xs">
                      <Sha value={item.commit.oid} className="select-none" />
                      <span className="truncate">{item.commit.author.name}</span>
                      <RelativeTime value={new Date(item.commit.author.time * 1000).toISOString()} short />
                    </p>
                  </div>
                )}
              />
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <FileDiffView key={keyOf(entry)} diff={toDiff(entry)} />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
