import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { LineRange } from "@/bindings/LineRange";
import {
  Button,
  Dialog,
  ErrorState,
  Field,
  Input,
  RelativeTime,
  Segmented,
  Sha,
  SkeletonRows,
  useDialogHandle,
} from "@/components";
import { useLineHistory } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { Hunks } from "./SimpleDiff";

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
      size="lg"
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
      <div className="mt-4 min-h-24">
        {error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : range && !data ? (
          <SkeletonRows count={4} />
        ) : data?.length === 0 ? (
          <p className="text-muted">{t("lineHistory.empty")}</p>
        ) : (
          data?.map((entry) => (
            <section key={entry.commit.oid} className="mb-3 overflow-hidden rounded-panel border border-line">
              <header className="flex min-w-0 items-center gap-2 border-line border-b px-3 py-1.5 text-sm">
                <Sha value={entry.commit.oid} />
                <span className="min-w-0 flex-1 truncate font-medium">{entry.commit.subject}</span>
                <span className="max-w-[30%] shrink-0 truncate text-subtle">{entry.commit.author.name}</span>
                <RelativeTime value={new Date(entry.commit.author.time * 1000).toISOString()} short />
              </header>
              <div className="overflow-x-auto">
                <Hunks hunks={entry.hunks} />
              </div>
            </section>
          ))
        )}
      </div>
    </Dialog>
  );
}
