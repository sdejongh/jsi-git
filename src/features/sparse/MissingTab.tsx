import { CloudDownload, History, PackageCheck } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Deepen } from "@/bindings/Deepen";
import {
  Button,
  Checkbox,
  CommandPreview,
  Disclosure,
  EmptyState,
  ErrorState,
  Explain,
  Field,
  Input,
  RadioList,
  Select,
  SkeletonRows,
} from "@/components";
import { RefPicker, toRevision, useRefs } from "@/components/refs";
import { useRemotes } from "@/ipc/remote";
import { useCloneExtent, useSparseState } from "@/ipc/sparse";
import type { RepoId } from "@/ipc/types";
import { useGitAtLeast } from "@/sequencer/version";
import { backfillCommand, deepenCommand, downloadFiles, downloadHistory } from "./actions";

/** What the clone left on the server: old commits, or the content of files. */
export function MissingTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("sparse");
  const { data, error, refetch } = useCloneExtent(repoId);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows />;
  if (!data.isShallow && data.partial.length === 0) {
    return <EmptyState icon={PackageCheck} title={t("complete.title")} description={t("complete.help")} />;
  }
  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-8 p-pad compact:gap-5">
      {data.isShallow && <Shallow repoId={repoId} />}
      {data.partial.map(({ name, filter }) => (
        <PartialClone key={name} repoId={repoId} remote={name} filter={filter} />
      ))}
    </div>
  );
}

function Shallow({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("sparse");
  const refs = useRefs(repoId);
  const remotes = useRemotes(repoId).data ?? [];
  const [type, setType] = useState<Deepen["type"]>("unshallow");
  const [commits, setCommits] = useState("100");
  const [date, setDate] = useState("");
  const [revision, setRevision] = useState("");
  const [chosenRemote, setRemote] = useState<string | null>(null);
  const number = Number(commits);
  const amount: Deepen =
    type === "by" || type === "depth"
      ? { type, commits: number }
      : type === "since"
        ? { type, date }
        : type === "excluding"
          ? { type, revision: toRevision(refs, revision) }
          : { type: "unshallow" };
  const ready =
    type === "unshallow" ||
    (type === "since"
      ? date !== ""
      : type === "excluding"
        ? revision.trim() !== ""
        : Number.isInteger(number) && number > 0);
  const types: Deepen["type"][] = ["unshallow", "by", "since", "depth", "excluding"];
  return (
    <form
      className="flex flex-col gap-4 compact:gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void downloadHistory(repoId, amount, chosenRemote);
      }}
    >
      <div>
        <h3 className="flex items-center gap-2 font-semibold text-lg">
          <History className="size-icon text-subtle" aria-hidden />
          {t("deepen.title")}
        </h3>
        <Explain className="mt-1">{t("deepen.help")}</Explain>
      </div>
      <RadioList
        label={t("deepen.title")}
        value={type}
        onValueChange={setType}
        options={types.map((value) => ({
          value,
          label: t(`deepen.${value}`),
          help: value === "unshallow" || value === "depth" ? t(`deepen.${value}Help`) : undefined,
        }))}
      />
      {(type === "by" || type === "depth") && (
        <Field label={t("deepen.commits")} inline>
          <Input
            type="number"
            min={1}
            className="w-28"
            value={commits}
            onChange={({ target }) => setCommits(target.value)}
          />
        </Field>
      )}
      {type === "since" && (
        <Field label={t("deepen.date")} inline>
          <Input type="date" className="w-44" value={date} onChange={({ target }) => setDate(target.value)} />
        </Field>
      )}
      {type === "excluding" && (
        <Field label={t("deepen.revision")} help={t("deepen.revisionHelp")}>
          <RefPicker repoId={repoId} value={revision} onChange={setRevision} />
        </Field>
      )}
      {remotes.length > 1 && (
        <Field label={t("deepen.remote")} inline>
          <Select
            className="w-52"
            value={chosenRemote ?? "auto"}
            onValueChange={(value) => setRemote(value === "auto" ? null : value)}
            options={[
              { value: "auto", label: t("deepen.usualRemote") },
              ...remotes.map(({ name }) => ({ value: name, label: name })),
            ]}
          />
        </Field>
      )}
      <CommandPreview command={deepenCommand(amount, chosenRemote)} />
      <div>
        <Button type="submit" variant="primary" icon={CloudDownload} disabled={!ready}>
          {t("deepen.submit")}
        </Button>
      </div>
    </form>
  );
}

const simpleFilters = ["blob:none", "tree:0"];

function PartialClone({ repoId, remote, filter }: { repoId: RepoId; remote: string; filter: string | null }) {
  const { t } = useTranslation("sparse");
  const isSparse = useSparseState(repoId).data?.enabled ?? false;
  const canBackfill = useGitAtLeast(2, 49);
  const [onlyChosen, setOnlyChosen] = useState(true);
  const [batch, setBatch] = useState("");
  const options = {
    ...(isSparse && onlyChosen && { sparse: true }),
    ...(Number(batch) > 0 && { minBatchSize: Number(batch) }),
  };
  return (
    <section className="flex flex-col gap-4 compact:gap-3">
      <div>
        <h3 className="flex items-center gap-2 font-semibold text-lg">
          <CloudDownload className="size-icon text-subtle" aria-hidden />
          {t("backfill.title", { remote })}
        </h3>
        <p className="mt-1 text-pretty text-muted">
          {filter === null || simpleFilters.includes(filter)
            ? t("backfill.help")
            : t("backfill.helpFilter", { filter })}
        </p>
      </div>
      {isSparse && (
        <Checkbox
          checked={onlyChosen}
          onCheckedChange={setOnlyChosen}
          label={t("backfill.sparse")}
          help={t("backfill.sparseHelp")}
        />
      )}
      <Disclosure defaultOpen={false}>
        <Field label={t("backfill.batch")} help={t("backfill.batchHelp")} inline>
          <Input
            type="number"
            min={1}
            className="w-32"
            placeholder="50000"
            value={batch}
            onChange={({ target }) => setBatch(target.value)}
          />
        </Field>
      </Disclosure>
      <CommandPreview command={backfillCommand(options)} />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          icon={CloudDownload}
          disabled={!canBackfill}
          onClick={() => void downloadFiles(repoId, options)}
        >
          {t("backfill.submit")}
        </Button>
        {!canBackfill && (
          <p className="text-muted text-sm">{t("sequencer:version.title", { version: "2.49" })}</p>
        )}
      </div>
    </section>
  );
}
