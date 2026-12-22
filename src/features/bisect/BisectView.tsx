import { Binary, Copy, GitBranchPlus, GitCommitVertical, Play, RotateCcw, Square, Undo2 } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BisectState } from "@/bindings/BisectState";
import {
  Button,
  Checkbox,
  CommandPreview,
  confirmDestructive,
  Disclosure,
  displayPath,
  Field,
  formatCommand,
  Input,
  PanelHeader,
  RelativeTime,
  Sha,
  SkeletonRows,
  Textarea,
  toast,
  VirtualList,
} from "@/components";
import { QueryError } from "@/components/code";
import { RefPicker } from "@/components/refs";
import type { ViewProps } from "@/extensions";
import { runOperation } from "@/extensions/actions";
import { showInHistory, useIncomingParams } from "@/extensions/links";
import { getBisectCandidates, getBisectLog, startBisect, useBisectState } from "@/ipc/bisect";
import { useCommit } from "@/ipc/history";
import { cancelOperation } from "@/ipc/operation";
import { useRepoQuery } from "@/ipc/queries";
import { useStatus } from "@/ipc/status";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { createBranch, mark, replay, revertFound, stopSearch } from "./actions";
import { emptyForm, hasCustomTerms, phaseOf, type StartForm, startOptions, termsError } from "./model";
import { emptyRun, useBisectStore, viewId } from "./store";
import { Verdicts } from "./Verdicts";

export default function BisectView({ repoId, params }: ViewProps) {
  const { t } = useTranslation("bisect");
  const query = useBisectState(repoId);
  useIncomingParams(repoId, viewId, params, ({ bad, good }) => {
    const values: Partial<StartForm> = {};
    if (typeof bad === "string") values.bad = bad;
    if (typeof good === "string") values.good = good;
    if (Object.keys(values).length > 0) useBisectStore.getState().edit(repoId, values);
  });
  const state = query.data;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("title")}
        actions={
          state && (
            <Button size="sm" icon={Square} onClick={() => void stopSearch(repoId, state)}>
              {t(state.outcome ? "stop.finish" : "stop.button")}
            </Button>
          )
        }
      />
      {query.error ? (
        <QueryError error={query.error} onRetry={() => void query.refetch()} />
      ) : query.isPending ? (
        <SkeletonRows />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto flex max-w-3xl flex-col gap-5 p-pad compact:gap-3">
            {state ? <Search repoId={repoId} state={state} /> : <Start repoId={repoId} />}
          </div>
        </div>
      )}
    </div>
  );
}

function Start({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("bisect");
  const form = useBisectStore((store) => store.forms[repoId] ?? emptyForm);
  const edit = (values: Partial<StartForm>) => useBisectStore.getState().edit(repoId, values);
  const [log, setLog] = useState("");
  const mode = useSettings((state) => state.mode);
  const error = termsError(form);
  const status = useStatus(repoId).data;
  const isDirty =
    status?.files.some((file) => file.kind === "tracked" || file.kind === "conflicted") ?? false;
  const bisect = formatCommand(
    "bisect",
    "start",
    form.badTerm && `--term-bad=${form.badTerm}`,
    form.goodTerm && `--term-good=${form.goodTerm}`,
    form.firstParent && "--first-parent",
    form.noCheckout && "--no-checkout",
    form.good && form.bad,
    form.good,
    form.paths.trim() !== "" && "--",
    ...(startOptions(form).paths ?? []),
  );
  const stashes = isDirty && form.setAside && !form.noCheckout;
  const command = stashes ? `${formatCommand("stash", "push")}\n${bisect}` : bisect;
  const start = (event: FormEvent) => {
    event.preventDefault();
    if (error) return;
    void runOperation({
      repoId,
      title: t("starting"),
      command,
      refresh: ["status", "refs", "operation"],
      run: (opId) => startBisect(repoId, startOptions(form), opId),
    });
  };
  const terms = (
    <div className="grid grid-cols-2 gap-3">
      <Field label={t("start.badTerm")} error={error ? t(`terms.${error}`) : undefined}>
        <Input
          mono
          value={form.badTerm}
          placeholder="bad"
          onChange={(event) => edit({ badTerm: event.target.value })}
        />
      </Field>
      <Field label={t("start.goodTerm")}>
        <Input
          mono
          value={form.goodTerm}
          placeholder="good"
          onChange={(event) => edit({ goodTerm: event.target.value })}
        />
      </Field>
    </div>
  );
  return (
    <>
      <div className="flex items-start gap-3">
        <Binary className="mt-0.5 size-6 shrink-0 text-accent-text" aria-hidden />
        <div>
          <h2 className="font-semibold text-lg">{t("intro.title")}</h2>
          <p className="text-pretty text-muted compact:hidden">{t("intro.text")}</p>
        </div>
      </div>
      <form onSubmit={start} className="flex flex-col gap-4 compact:gap-2.5">
        <div className="flex flex-wrap gap-4">
          <Field label={t("start.bad")} help={mode === "guided" ? t("start.badHelp") : undefined}>
            <RefPicker repoId={repoId} value={form.bad} onChange={(bad) => edit({ bad })} />
          </Field>
          <Field label={t("start.good")} help={mode === "guided" ? t("start.goodHelp") : undefined}>
            <RefPicker
              repoId={repoId}
              value={form.good ?? ""}
              onChange={(good) => edit({ good: good || null })}
              placeholder={t("start.later")}
            />
          </Field>
        </div>
        <Disclosure title={t("start.advanced")} defaultOpen={false}>
          {terms}
          <Field label={t("start.paths")} help={t("start.pathsHelp")} optional>
            <Textarea
              mono
              rows={2}
              value={form.paths}
              onChange={(event) => edit({ paths: event.target.value })}
            />
          </Field>
          <Checkbox
            checked={form.firstParent}
            onCheckedChange={(firstParent) => edit({ firstParent })}
            label={t("start.firstParent")}
          />
          <Checkbox
            checked={form.noCheckout}
            onCheckedChange={(noCheckout) => edit({ noCheckout })}
            label={t("start.noCheckout")}
          />
        </Disclosure>
        {isDirty && !form.noCheckout && (
          <Checkbox
            checked={form.setAside}
            onCheckedChange={(setAside) => edit({ setAside })}
            label={t("start.setAside")}
          />
        )}
        <CommandPreview command={command} />
        <Button type="submit" variant="primary" icon={Play} disabled={error !== null} className="self-start">
          {t("start.go")}
        </Button>
      </form>
      <Disclosure title={t("replay.resume")} defaultOpen={false}>
        <Field label={t("replay.paste")}>
          <Textarea mono rows={5} value={log} onChange={(event) => setLog(event.target.value)} />
        </Field>
        <Button
          className="self-start"
          disabled={log.trim() === ""}
          onClick={() => void replay(repoId, null, log)}
        >
          {t("replay.confirm")}
        </Button>
      </Disclosure>
    </>
  );
}

function CommitCard({
  repoId,
  oid,
  label,
  actions,
}: {
  repoId: RepoId;
  oid: string;
  label: string;
  actions?: ReactNode;
}) {
  const { data } = useCommit(repoId, oid);
  return (
    <section
      aria-label={label}
      className="flex flex-col gap-2 rounded-panel border border-line bg-surface p-4 compact:p-3"
    >
      <p className="text-sm text-subtle">{label}</p>
      <h3 className="select-text text-pretty font-semibold text-lg">
        {data?.commit.subject ?? oid.slice(0, 8)}
      </h3>
      <p className="text-muted text-sm">
        <Sha value={oid} />
        {data && (
          <>
            {" · "}
            {data.commit.author.name} · <RelativeTime value={data.commit.author.time * 1000} />
          </>
        )}
      </p>
      {actions && <div className="flex flex-wrap gap-2 pt-1">{actions}</div>}
    </section>
  );
}

function Search({ repoId, state }: { repoId: RepoId; state: BisectState }) {
  const { t } = useTranslation("bisect");
  const phase = phaseOf(state);
  const running = useBisectStore((store) => (store.runs[repoId] ?? emptyRun).opId !== null);
  const scope = state.paths.length > 0 ? state.paths.map(displayPath).join(", ") : null;

  if (state.outcome?.type === "found") {
    return <Found repoId={repoId} oid={state.outcome.commit} setAside={state.setAside} />;
  }
  return (
    <>
      {phase === "inconclusive" && <p className="text-pretty">{t("inconclusive")}</p>}
      {phase === "waiting" && <Waiting repoId={repoId} state={state} />}
      {phase === "testing" && state.current && (
        <>
          <CommitCard
            repoId={repoId}
            oid={state.current}
            label={t(state.noCheckout ? "current.head" : "current.checkedOut")}
          />
          <div className="flex flex-col gap-2">
            <p className="font-medium">
              {hasCustomTerms(state.terms) ? t("current.askCustom", state.terms) : t("current.ask")}
            </p>
            <div className="flex flex-wrap gap-2">
              <Verdicts repoId={repoId} terms={state.terms} disabled={running} />
            </div>
            <p role="status" className="text-muted text-sm">
              {state.remaining !== null && t("remaining", { count: state.remaining })}{" "}
              {state.steps !== null && t("stepsLeft", { count: state.steps })}
            </p>
          </div>
        </>
      )}
      {state.setAside && <p className="text-pretty text-muted text-sm">{t("aside.waiting")}</p>}
      {scope && <p className="text-muted text-sm">{t("limitedTo", { paths: scope })}</p>}
      <Candidates repoId={repoId} state={state} open={phase === "inconclusive"} />
      {(phase === "testing" || running) && <RunCommand repoId={repoId} />}
      <Log repoId={repoId} state={state} />
    </>
  );
}

/** One of the two ends is still unknown. */
function Waiting({ repoId, state }: { repoId: RepoId; state: BisectState }) {
  const { t } = useTranslation("bisect");
  const [revision, setRevision] = useState("");
  const missing = state.bad === null ? "bad" : "good";
  const label = t(`start.${missing}`);
  return (
    <div className="flex flex-col gap-3">
      <p>{t(`waiting.${missing}`)}</p>
      <div className="flex flex-wrap items-center gap-2">
        <RefPicker
          repoId={repoId}
          value={revision}
          onChange={setRevision}
          label={label}
          placeholder={t("waiting.choose")}
        />
        <Button
          variant="primary"
          disabled={!revision.trim()}
          onClick={() => void mark(repoId, missing, [revision.trim()])}
        >
          {t("waiting.confirm")}
        </Button>
      </div>
    </div>
  );
}

function Found({ repoId, oid, setAside }: { repoId: RepoId; oid: string; setAside: boolean }) {
  const { t } = useTranslation("bisect");
  const { data } = useCommit(repoId, oid);
  return (
    <>
      <CommitCard
        repoId={repoId}
        oid={oid}
        label={t("found.label")}
        actions={
          <>
            <Button variant="primary" icon={GitCommitVertical} onClick={() => showInHistory(repoId, oid)}>
              {t("found.see")}
            </Button>
            <Button
              icon={Undo2}
              onClick={() => void revertFound(repoId, oid, data?.commit.subject ?? oid.slice(0, 8))}
            >
              {t("found.revert")}
            </Button>
            <Button icon={GitBranchPlus} onClick={() => void createBranch(repoId, oid)}>
              {t("found.branch")}
            </Button>
          </>
        }
      />
      <p className="text-pretty text-muted">{t("found.next")}</p>
      {setAside && <p className="text-pretty text-muted text-sm">{t("aside.waiting")}</p>}
      <Log repoId={repoId} state={null} />
    </>
  );
}

function CandidateRow({ repoId, oid }: { repoId: RepoId; oid: string }) {
  const { data } = useCommit(repoId, oid);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <span className="font-mono text-sm text-subtle">{oid.slice(0, 8)}</span>
      <span className="min-w-0 flex-1 truncate">{data?.commit.subject}</span>
    </span>
  );
}

function Candidates({ repoId, state, open }: { repoId: RepoId; state: BisectState; open: boolean }) {
  const { t } = useTranslation("bisect");
  const query = useRepoQuery(
    repoId,
    "operation",
    ["bisect", "candidates", state.bad, state.good, state.skipped],
    () => getBisectCandidates(repoId),
  );
  const [selected, setSelected] = useState<string[]>([]);
  const list = state.outcome?.type === "inconclusive" ? state.outcome.candidates : (query.data ?? []);
  if (list.length === 0) return null;
  const content = (
    <div className="flex h-56 flex-col compact:h-40">
      <VirtualList
        items={list}
        getKey={(oid) => oid}
        label={t("candidates.label")}
        selectedKeys={selected}
        onSelectionChange={setSelected}
        onActivate={(oid) => showInHistory(repoId, oid)}
        renderRow={(oid) => <CandidateRow repoId={repoId} oid={oid} />}
      />
    </div>
  );
  return open ? (
    content
  ) : (
    <Disclosure title={t("candidates.title", { count: list.length })} defaultOpen={false}>
      {content}
    </Disclosure>
  );
}

/** Lets a command answer for the user. It runs code, so it is warned about first. */
function RunCommand({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("bisect");
  const run = useBisectStore((store) => store.runs[repoId] ?? emptyRun);
  const { setCommand, run: start } = useBisectStore.getState();
  const preview = formatCommand("bisect", "run", "sh", "-c", run.command || "<command>");
  const output = useRef<HTMLPreElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows what arrives
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [run.output]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!run.command.trim()) return;
    const confirmed = await confirmDestructive({
      title: t("run.warningTitle"),
      description: t("run.warning"),
      losses: [],
      confirmLabel: t("run.confirm"),
      command: preview,
      acknowledge: t("run.acknowledge"),
    });
    if (confirmed) await start(repoId, t("run.running"), preview);
  };
  const body = (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <Field label={t("run.command")} help={t("run.help")}>
        <Input
          mono
          value={run.command}
          placeholder="npm test"
          onChange={(event) => setCommand(repoId, event.target.value)}
        />
      </Field>
      {run.opId ? (
        <Button
          className="self-start"
          icon={Square}
          onClick={() => run.opId && void cancelOperation(run.opId).catch(() => {})}
        >
          {t("run.cancel")}
        </Button>
      ) : (
        <Button type="submit" className="self-start" icon={Play} disabled={!run.command.trim()}>
          {t("run.go")}
        </Button>
      )}
    </form>
  );
  const printed = (run.opId || run.output) && (
    <section aria-label={t("run.output")}>
      <pre
        ref={output}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a long output is scrolled from the keyboard
        tabIndex={0}
        aria-live="off"
        className="max-h-64 min-h-16 select-text overflow-auto rounded-panel border border-line bg-sunken p-3 font-mono text-sm"
      >
        {run.output}
      </pre>
    </section>
  );
  return (
    <>
      {run.opId ? (
        body
      ) : (
        <Disclosure title={t("run.title")} defaultOpen={false}>
          {body}
        </Disclosure>
      )}
      {printed}
    </>
  );
}

function Log({ repoId, state }: { repoId: RepoId; state: BisectState | null }) {
  const { t } = useTranslation("bisect");
  return (
    <Disclosure title={t("log.title")} defaultOpen={false}>
      <LogContent repoId={repoId} state={state} />
    </Disclosure>
  );
}

function LogContent({ repoId, state }: { repoId: RepoId; state: BisectState | null }) {
  const { t } = useTranslation("bisect");
  const query = useRepoQuery(repoId, "operation", ["bisect", "log"], () => getBisectLog(repoId));
  const [edited, setEdited] = useState<string | null>(null);
  const log = edited ?? query.data ?? "";
  return (
    <>
      <Field label={t("log.label")} help={state ? t("log.help") : undefined}>
        <Textarea
          mono
          rows={8}
          readOnly={!state}
          value={log}
          onChange={(event) => setEdited(event.target.value)}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          icon={Copy}
          onClick={async () => {
            await navigator.clipboard.writeText(log);
            toast({ title: t("log.copied"), tone: "success", duration: 2000 });
          }}
        >
          {t("log.copy")}
        </Button>
        {state && (
          <Button
            size="sm"
            icon={RotateCcw}
            disabled={log.trim() === ""}
            onClick={() => void replay(repoId, state, log).then(() => setEdited(null))}
          >
            {t("log.replay")}
          </Button>
        )}
      </div>
    </>
  );
}
