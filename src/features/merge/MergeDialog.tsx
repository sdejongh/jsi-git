import { CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StrategyOptions } from "@/bindings/StrategyOptions";
import {
  Button,
  Checkbox,
  CommandPreview,
  cn,
  Dialog,
  Disclosure,
  ErrorState,
  Field,
  IconButton,
  Input,
  PathList,
  RadioList,
  Select,
  SkeletonRows,
  Textarea,
  useDialogHandle,
} from "@/components";
import {
  CommitLines,
  findRef,
  type PickableRef,
  RefPicker,
  refIcons,
  shortRef,
  toRevision,
  useRefs,
} from "@/components/refs";
import { useBranchComparison } from "@/ipc/branch";
import { useDiffFiles } from "@/ipc/history";
import { useMergeMessage, useMergePreview } from "@/ipc/merge";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { merge } from "./actions";
import {
  canMerge,
  expect,
  type How,
  initialForm,
  type MergeForm,
  mergeCommand,
  type Outcome,
  toOptions,
} from "./model";
import { Sketch, type SketchKind } from "./Sketch";

const sketches: Record<Outcome, SketchKind> = {
  upToDate: "none",
  fastForward: "fastForward",
  commit: "commit",
  prepared: "squash",
  conflicts: "commit",
  squash: "squash",
  squashConflicts: "squash",
  notForward: "commit",
  unrelated: "commit",
  severalConflicts: "commit",
};

const usualHows: readonly How[] = ["auto", "commit", "squash"];
const hows: readonly How[] = [...usualHows, "forwardOnly"];
const warns: readonly Outcome[] = [
  "conflicts",
  "squashConflicts",
  "notForward",
  "unrelated",
  "severalConflicts",
];

/** Chooses what to merge into the current branch, and shows what it will do before doing it. */
export function MergeDialog({ repoId, sources }: { repoId: RepoId; sources: readonly string[] }) {
  const { t } = useTranslation("merge");
  const { open, close } = useDialogHandle();
  const isGuided = useSettings((state) => state.mode === "guided");
  const refs = useRefs(repoId);
  const current = refs.find((ref) => ref.branch?.current);
  const into = current?.name ?? "HEAD";
  const [names, setNames] = useState<readonly string[]>(sources);
  const [adding, setAdding] = useState("");
  const [form, setForm] = useState<MergeForm>(initialForm);
  const change = (values: Partial<MergeForm>) => setForm((before) => ({ ...before, ...values }));
  const isFree = useCallback(
    (ref: PickableRef) => !ref.branch?.current && !names.includes(ref.name) && !names.includes(ref.fullName),
    [names],
  );
  // What is typed counts too, without having to add it first.
  const typed = findRef(refs, adding);
  const all = useMemo(() => {
    const chosen = typed && names.length === 0 ? [typed.fullName] : names;
    return chosen.map((name) => {
      const ref = findRef(refs, name);
      return { ref, name: ref?.name ?? shortRef(name), revision: toRevision(refs, name) };
    });
  }, [names, typed, refs]);
  const revisions = useMemo(() => all.map((source) => source.revision), [all]);
  const preview = useMergePreview(repoId, revisions, form.strategy);
  const message = useMergeMessage(repoId, revisions, form.how !== "squash").data;
  const outcome = preview.data && expect(preview.data, form, all.length);
  const options = toOptions(form);
  const ready = outcome !== undefined && canMerge(outcome);
  const add = (name: string) => {
    if (name.trim() === "" || names.includes(name)) return;
    setNames([...names, name]);
    setAdding("");
  };
  const submit = () => {
    if (!ready) return;
    close();
    void merge(repoId, all, options);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      size="lg"
      title={t("merge.title", { into })}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!ready}
            loading={preview.isFetching && !preview.data}
          >
            {outcome && ready ? t(`submit.${outcome}`) : t("submit.commit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <section>
          <h3 className="mb-1.5 font-medium">{t("sources.title")}</h3>
          {names.length > 0 && (
            <ul className="mb-2 flex flex-col gap-1">
              {all.map((source) => (
                <Source
                  key={source.revision}
                  repoId={repoId}
                  source={source}
                  onRemove={() =>
                    setNames(names.filter((name) => toRevision(refs, name) !== source.revision))
                  }
                />
              ))}
            </ul>
          )}
          <RefPicker
            repoId={repoId}
            value={adding}
            onChange={setAdding}
            onPick={(ref) => add(ref.fullName)}
            filter={isFree}
            label={names.length === 0 ? t("sources.choose") : t("sources.add")}
            placeholder={names.length === 0 ? t("sources.choose") : t("sources.add")}
          />
        </section>

        {revisions.length > 0 && (
          <section aria-live="polite" className="rounded-control border border-line bg-sunken">
            {preview.error ? (
              <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />
            ) : !outcome || !preview.data ? (
              <SkeletonRows count={2} />
            ) : (
              <Preview
                repoId={repoId}
                into={into}
                sources={all}
                outcome={outcome}
                result={preview.data.result}
                conflicts={preview.data.conflicts.map((file) => file.path)}
                culprit={all[preview.data.conflictingRevision ?? -1]?.name}
              />
            )}
          </section>
        )}

        <Field label={t("how.title")}>
          <RadioList<How>
            label={t("how.title")}
            value={form.how}
            onValueChange={(how) => change({ how })}
            options={(isGuided && form.how !== "forwardOnly" ? usualHows : hows).map((how) => ({
              value: how,
              label: t(`how.${how}`),
              help: t(`how.${how}Help`),
            }))}
          />
        </Field>

        {(outcome === "commit" || outcome === "conflicts" || outcome === "prepared") && (
          <Field label={t("message")} help={outcome === "commit" ? undefined : t("messageLater")}>
            <Textarea
              mono
              rows={3}
              value={form.message ?? message ?? ""}
              onChange={(event) => change({ message: event.target.value })}
            />
          </Field>
        )}

        <Disclosure defaultOpen={false}>
          <Strategy value={form.strategy} onChange={(strategy) => change({ strategy })} />
          <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
            {isGuided && (
              <Checkbox
                checked={form.how === "forwardOnly"}
                onCheckedChange={(checked) => change({ how: checked ? "forwardOnly" : "auto" })}
                label={t("how.forwardOnly")}
                help={t("how.forwardOnlyHelp")}
              />
            )}
            {(
              [
                "autostash",
                "stopsBeforeCommit",
                "signoff",
                "signs",
                "verifySignatures",
                "skipHooks",
                "allowsUnrelated",
              ] as const
            ).map((key) => (
              <Checkbox
                key={key}
                checked={form[key]}
                onCheckedChange={(checked) => change({ [key]: checked })}
                label={t(`option.${key}`)}
                help={t(`option.${key}Help`)}
                disabled={form.how === "squash" && ["stopsBeforeCommit", "signoff", "signs"].includes(key)}
              />
            ))}
          </div>
        </Disclosure>
        {/* The question unrelated histories ask is worth more than a box among others. */}
        {outcome === "unrelated" && (
          <Checkbox
            checked={form.allowsUnrelated}
            onCheckedChange={(allowsUnrelated) => change({ allowsUnrelated })}
            label={t("option.allowsUnrelated")}
            help={t("option.allowsUnrelatedHelp")}
          />
        )}
        <CommandPreview
          command={mergeCommand(
            all.map((source) => source.name),
            options,
          )}
        />
      </div>
    </Dialog>
  );
}

interface SourceItem {
  ref: PickableRef | undefined;
  name: string;
  revision: string;
}

function Source({ repoId, source, onRemove }: { repoId: RepoId; source: SourceItem; onRemove: () => void }) {
  const { t } = useTranslation("merge");
  const { data } = useBranchComparison(repoId, "HEAD", source.revision);
  const Icon = refIcons[source.ref?.kind ?? "local"];
  return (
    <li className="flex items-center gap-2.5 rounded-control border border-line bg-raised py-1 pr-1 pl-3">
      <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
      <span className="min-w-0 flex-1 truncate font-medium" title={source.name}>
        {source.name}
      </span>
      {data && (
        <span className="tabular shrink-0 text-muted text-sm">
          {t("sources.commits", { count: data.rightTotal })}
        </span>
      )}
      <IconButton icon={X} size="sm" label={t("sources.remove", { name: source.name })} onClick={onRemove} />
    </li>
  );
}

function Preview({
  repoId,
  into,
  sources,
  outcome,
  result,
  conflicts,
  culprit,
}: {
  repoId: RepoId;
  into: string;
  sources: readonly SourceItem[];
  outcome: Outcome;
  result: string;
  conflicts: string[];
  culprit: string | undefined;
}) {
  const { t } = useTranslation("merge");
  const [first] = sources;
  const comparison = useBranchComparison(repoId, "HEAD", first?.revision ?? null).data;
  const changes = outcome !== "upToDate" && outcome !== "unrelated";
  const names = sources.map((source) => source.name).join(", ");
  const isWarning = warns.includes(outcome);
  const Icon = isWarning ? TriangleAlert : outcome === "upToDate" ? Info : CircleCheck;
  return (
    <div className="p-4 compact:p-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Sketch
          kind={sketches[outcome]}
          own={comparison?.leftTotal ?? 0}
          other={comparison?.rightTotal ?? 1}
        />
        <div className="min-w-0 flex-1 basis-64">
          <p className="flex items-start gap-2 font-semibold">
            <Icon
              className={cn("mt-[0.15em] size-icon shrink-0", isWarning ? "text-conflict" : "text-added")}
              aria-hidden
            />
            <span className="text-pretty">
              {t(`preview.${outcome}`, { count: conflicts.length, into, names })}
            </span>
          </p>
          <p className="mt-1 text-pretty text-muted text-sm">
            {t(`preview.${outcome}Help`, { count: comparison?.rightTotal ?? 0, into, names, culprit })}
          </p>
        </div>
      </div>
      {conflicts.length > 0 && <PathList title={t("preview.files")} paths={conflicts} />}
      {changes && (
        <div className="mt-3 grid gap-x-6 gap-y-2">
          {comparison && comparison.rightTotal > 0 && sources.length === 1 && (
            <Fold title={t("preview.commits", { count: comparison.rightTotal })}>
              <CommitLines commits={comparison.onlyRight} total={comparison.rightTotal} />
            </Fold>
          )}
          <ChangedFiles repoId={repoId} result={result} />
        </div>
      )}
    </div>
  );
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Disclosure title={title} defaultOpen={false} className="border-0 pt-0">
      {children}
    </Disclosure>
  );
}

function ChangedFiles({ repoId, result }: { repoId: RepoId; result: string }) {
  const { t } = useTranslation("merge");
  const { data } = useDiffFiles(repoId, { type: "revisions", from: "HEAD", to: result });
  if (!data || data.length === 0) return null;
  return (
    <Fold title={t("preview.changes", { count: data.length })}>
      <ul className="max-h-44 overflow-y-auto rounded-control border border-line bg-surface py-1">
        {data.map((file) => (
          <li key={file.path} className="flex items-baseline gap-3 px-3 py-0.5 font-mono text-sm">
            <span className="min-w-0 flex-1 break-all">{file.path}</span>
            {file.additions !== null && (
              <span className="tabular shrink-0">
                <span className="text-added">+{file.additions}</span>{" "}
                <span className="text-removed">−{file.deletions}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
    </Fold>
  );
}

const none = "none";

/** How git combines the two sides. Each choice changes the preview above. */
function Strategy({
  value,
  onChange,
}: {
  value: StrategyOptions;
  onChange: (value: StrategyOptions) => void;
}) {
  const { t } = useTranslation("merge");
  const choose = <K extends keyof StrategyOptions>(key: K, chosen: StrategyOptions[K] | typeof none) => {
    const { [key]: _, ...rest } = value;
    onChange(chosen === none || chosen === undefined ? rest : { ...rest, [key]: chosen });
  };
  const list = <V extends string>(name: string, values: readonly V[]) =>
    [none, ...values].map((option) => ({ value: option as V, label: t(`strategy.${name}.${option}`) }));
  return (
    <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 compact:gap-y-3">
      <Field label={t("strategy.favor.label")} help={t("strategy.favor.help")}>
        <Select
          value={value.favor ?? (none as never)}
          onValueChange={(favor) => choose("favor", favor)}
          options={list("favor", ["ours", "theirs"] as const)}
        />
      </Field>
      <Field
        label={t("strategy.name.label")}
        help={value.strategy === "ours" ? t("strategy.name.oursHelp") : undefined}
      >
        <Select
          value={value.strategy ?? (none as never)}
          onValueChange={(strategy) => choose("strategy", strategy)}
          options={list("name", ["ort", "resolve", "octopus", "ours", "subtree"] as const)}
        />
      </Field>
      <Field label={t("strategy.whitespace.label")}>
        <Select
          value={value.ignoreWhitespace ?? (none as never)}
          onValueChange={(mode) => choose("ignoreWhitespace", mode)}
          options={list("whitespace", ["carriageReturnAtLineEnd", "atLineEnd", "amount", "all"] as const)}
        />
      </Field>
      <Field label={t("strategy.algorithm.label")}>
        <Select
          value={value.diffAlgorithm ?? (none as never)}
          onValueChange={(algorithm) => choose("diffAlgorithm", algorithm)}
          options={list("algorithm", ["myers", "minimal", "patience", "histogram"] as const)}
        />
      </Field>
      <Field label={t("strategy.renames.label")} help={t("strategy.renames.help")}>
        <Input
          type="number"
          min={0}
          max={100}
          value={value.renameThreshold ?? ""}
          placeholder="50"
          onChange={({ target }) =>
            choose(
              "renameThreshold",
              target.value === "" ? undefined : Math.min(100, Math.max(0, Math.round(Number(target.value)))),
            )
          }
        />
      </Field>
      <Field label={t("strategy.subtree.label")} help={t("strategy.subtree.help")}>
        <Input
          mono
          value={value.subtree ?? ""}
          onChange={({ target }) => choose("subtree", target.value === "" ? undefined : target.value)}
        />
      </Field>
      <Checkbox
        checked={value.renormalize ?? false}
        onCheckedChange={(checked) => choose("renormalize", checked || undefined)}
        label={t("strategy.renormalize")}
        help={t("strategy.renormalizeHelp")}
      />
    </div>
  );
}
