import { CircleCheck, GitCommitHorizontal, Rows3, Undo2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, FilePath, Sha, Textarea } from "@/components";
import { navigate } from "@/extensions";
import { useComparison } from "@/ipc/history";
import { useStatus } from "@/ipc/status";
import type { Repository } from "@/ipc/types";
import { commitPart, joinAgain, messageOf, remainingFiles, type Split } from "./split";

/** One commit after the other: some files, a message, and again until nothing is left. */
export function SplitPanel({ repo, split }: { repo: Repository; split: Split }) {
  const { t } = useTranslation("rebase");
  const status = useStatus(repo.id).data;
  const made = useComparison(repo.id, split.parent, "HEAD").data?.onlyRight ?? [];
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState(messageOf(split.detail));
  const [isBusy, setBusy] = useState(false);
  if (!status) return null;
  const files = remainingFiles(split, status.files);
  // The last one has nowhere else to go.
  const chosen = files.length === 1 ? files : files.filter(({ path }) => ticked.has(path));
  const isLast = chosen.length === files.length;

  const commit = async () => {
    if (isBusy || chosen.length === 0 || message.trim() === "") return;
    setBusy(true);
    const isDone = await commitPart(repo.id, split, chosen, message);
    setBusy(false);
    if (isDone) setTicked(new Set());
  };

  const list = made.length > 0 && (
    <ol aria-label={t("split.made", { count: made.length })} className="text-sm">
      {made.toReversed().map(({ oid, subject }, i) => (
        <li key={oid} className="flex min-w-0 items-center gap-2 py-0.5">
          <CircleCheck className="size-4 shrink-0 text-added" aria-hidden />
          <span className="tabular shrink-0 text-muted">{i + 1}.</span>
          <span className="min-w-0 truncate">{subject}</span>
          <Sha value={oid} className="text-xs" />
        </li>
      ))}
    </ol>
  );
  const join = (
    <Button size="sm" variant="ghost" icon={Undo2} onClick={() => void joinAgain(repo.id, split)}>
      {t("split.join")}
    </Button>
  );
  if (files.length === 0) {
    return (
      <div className="mt-2.5 flex flex-col gap-2 rounded-control border border-line bg-raised p-3">
        <p className="font-medium">{t("split.finished", { count: made.length })}</p>
        {list}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted text-sm">{t("stopped.goOn")}</span>
          {made.length > 0 && join}
        </div>
      </div>
    );
  }
  return (
    <form
      aria-label={t("split.start")}
      className="mt-2.5 flex flex-col gap-2.5 rounded-control border border-line bg-raised p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void commit();
      }}
    >
      {list}
      <div>
        <p className="font-medium">{t("split.title", { number: made.length + 1 })}</p>
        <p className="text-pretty text-muted text-sm">{t("split.help")}</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <fieldset className="min-w-0">
          <legend className="sr-only">{t("split.files")}</legend>
          <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-control border border-line px-2.5 py-2">
            {files.map(({ path }) => (
              <Checkbox
                key={path}
                checked={files.length === 1 || ticked.has(path)}
                disabled={files.length === 1}
                onCheckedChange={(checked) => {
                  const next = new Set(ticked);
                  if (checked) next.add(path);
                  else next.delete(path);
                  setTicked(next);
                }}
                label={<FilePath path={path} />}
              />
            ))}
          </div>
        </fieldset>
        <Textarea
          rows={4}
          aria-label={t("sequencer:message.label")}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          icon={GitCommitHorizontal}
          loading={isBusy}
          disabled={chosen.length === 0 || message.trim() === ""}
        >
          {chosen.length === 0
            ? t("split.commitNone")
            : t(isLast ? "split.commitAll" : "split.commit", { count: chosen.length })}
        </Button>
        <Button size="sm" icon={Rows3} onClick={() => navigate("changes", {}, repo.id)}>
          {t("split.lines")}
        </Button>
        {join}
      </div>
    </form>
  );
}
