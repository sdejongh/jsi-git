import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  EllipsisVertical,
  FileText,
  GitCommitVertical,
  History,
  ScrollText,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Popover } from "radix-ui";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BlameOptions } from "@/bindings/BlameOptions";
import {
  Avatar,
  Button,
  Checkbox,
  CommandPreview,
  displayPath,
  EmptyState,
  Explain,
  Field,
  formatCommand,
  formatRelative,
  IconButton,
  Menu,
  PanelHeader,
  RelativeTime,
  Select,
  Sha,
  SkeletonRows,
} from "@/components";
import { CodeLines, type CodeLinesHandle, QueryError, RevisionPicker, revisionName } from "@/components/code";
import { navigate, targetMenuEntries, type ViewProps } from "@/extensions";
import { openFile, showInHistory, useIncomingParams } from "@/extensions/links";
import { getBlame } from "@/ipc/blame";
import { useCommit } from "@/ipc/history";
import { cancelOperation } from "@/ipc/operation";
import { queryClient, repoKey } from "@/ipc/queries";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { AGES, type BlameModel, before, blameModel, originOf, type Step, startsHunk } from "./model";
import { type Choices, emptySession, useBlameStore, viewId } from "./store";

/** Tint of the gutter by age, readable on both themes; the bar grows too, and the date is written. */
const ageStyle = (age: number) => ({
  background: `color-mix(in oklch, var(--accent) ${3 + age * 6}%, var(--surface))`,
  bar: 2 + age,
});

export default function BlameView({ repoId, params }: ViewProps) {
  const { t } = useTranslation("blame");
  const step = useBlameStore((state) => (state.repos[repoId] ?? emptySession).trail.at(-1));
  useIncomingParams(repoId, viewId, params, ({ path, revision, line }) => {
    if (typeof path !== "string") return;
    useBlameStore.getState().open(repoId, {
      path,
      revision: typeof revision === "string" ? revision : null,
      line: typeof line === "number" ? line : 1,
    });
  });
  if (!step) {
    return (
      <EmptyState
        icon={ScrollText}
        title={t("none")}
        description={t("noneHelp")}
        actions={
          <Button variant="primary" onClick={() => navigate("files", {}, repoId)}>
            {t("chooseFile")}
          </Button>
        }
      />
    );
  }
  return <Blamed key={`${step.revision}\0${step.path}`} repoId={repoId} step={step} />;
}

const optionsOf = (choices: Choices, ignored: string[], revision: string | null): BlameOptions => ({
  revision: revision ?? undefined,
  ignoreWhitespace: choices.ignoreWhitespace,
  detect: choices.detect === "none" ? undefined : choices.detect,
  useIgnoreFile: choices.useIgnoreFile,
  noConfiguredIgnores: choices.noConfiguredIgnores,
  ignoreRevisions: ignored,
});

const detectFlags: Record<Choices["detect"], string[]> = {
  none: [],
  moves: ["-M"],
  copiesInCommit: ["-M", "-C"],
  copiesAtCreation: ["-M", "-C", "-C"],
  copiesAnywhere: ["-M", "-C", "-C", "-C"],
};

function commandOf(choices: Choices, ignored: string[], step: Step) {
  return formatCommand(
    "blame",
    choices.ignoreWhitespace && "-w",
    ...detectFlags[choices.detect],
    choices.useIgnoreFile && "--ignore-revs-file=.git-blame-ignore-revs",
    ...ignored.map((oid) => `--ignore-rev=${oid.slice(0, 8)}`),
    step.revision,
    "--",
    displayPath(step.path),
  );
}

function Blamed({ repoId, step }: { repoId: RepoId; step: Step }) {
  const { t } = useTranslation("blame");
  const choices = useBlameStore((state) => state.choices);
  const session = useBlameStore((state) => state.repos[repoId] ?? emptySession);
  const { back, replace } = useBlameStore.getState();
  const options = optionsOf(choices, session.ignored, step.revision);
  const queryKey = repoKey(repoId, step.revision === null ? "status" : "refs", "blame", step.path, options);
  const [isStopped, setStopped] = useState(false);
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const opId = crypto.randomUUID();
      signal.addEventListener("abort", () => void cancelOperation(opId).catch(() => {}));
      return getBlame(repoId, step.path, options, opId);
    },
    enabled: !isStopped,
  });
  const model = useMemo(() => (query.data ? blameModel(query.data) : null), [query.data]);
  const name = displayPath(step.path.slice(step.path.lastIndexOf("/") + 1));
  const depth = session.trail.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("heading", { name })}
        meta={<span className="min-w-0 truncate text-sm text-subtle">{displayPath(step.path)}</span>}
        actions={
          <>
            <Button
              size="sm"
              variant="ghost"
              icon={ArrowLeft}
              disabled={depth < 2}
              onClick={() => back(repoId)}
            >
              {t("back")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={FileText}
              onClick={() => openFile(repoId, { path: step.path, revision: step.revision })}
            >
              {t("showFile")}
            </Button>
          </>
        }
      />
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-line border-b px-pad py-2 compact:py-1">
        <RevisionPicker
          repoId={repoId}
          value={step.revision}
          onChange={(revision) => replace(repoId, { ...step, revision })}
          label={t("version")}
          worktree
          className="max-w-64"
        />
        <Options repoId={repoId} />
        {depth > 1 && <span className="text-muted text-sm">{t("depth", { count: depth - 1 })}</span>}
        <CommandPreview
          command={commandOf(choices, session.ignored, step)}
          className="ml-auto min-w-0 max-w-full"
        />
      </div>
      <Explain tipId="blame.intro" className="mx-pad mt-2">
        {t("intro")}
      </Explain>
      {query.error ? (
        <QueryError error={query.error} onRetry={() => void query.refetch()} />
      ) : model ? (
        model.lines.length === 0 ? (
          <EmptyState title={t("emptyFile")} />
        ) : (
          <Annotated repoId={repoId} step={step} model={model} />
        )
      ) : isStopped ? (
        <EmptyState
          title={t("stopped")}
          actions={<Button onClick={() => setStopped(false)}>{t("retry")}</Button>}
        />
      ) : (
        <div>
          <div className="flex items-center gap-3 px-pad py-2">
            <p role="status" className="text-muted">
              {t("reading")}
            </p>
            <Button
              size="sm"
              onClick={() => {
                setStopped(true);
                void queryClient.cancelQueries({ queryKey, exact: true });
              }}
            >
              {t("cancel")}
            </Button>
          </div>
          <SkeletonRows />
        </div>
      )}
    </div>
  );
}

function Options({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("blame");
  const choices = useBlameStore((state) => state.choices);
  const ignored = useBlameStore((state) => (state.repos[repoId] ?? emptySession).ignored);
  const { setChoices, ignore } = useBlameStore.getState();
  const mode = useSettings((state) => state.mode);
  const advanced = (
    <>
      <Field label={t("options.detect")}>
        <Select
          value={choices.detect}
          onValueChange={(detect) => setChoices({ detect })}
          options={(Object.keys(detectFlags) as Choices["detect"][]).map((value) => ({
            value,
            label: t(`options.detectChoice.${value}`),
          }))}
        />
      </Field>
      <Checkbox
        checked={choices.noConfiguredIgnores}
        onCheckedChange={(noConfiguredIgnores) => setChoices({ noConfiguredIgnores })}
        label={t("options.noConfigured")}
      />
    </>
  );
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button size="sm" icon={SlidersHorizontal}>
          {t("options.title")}
          {ignored.length > 0 && <span className="text-subtle">({ignored.length})</span>}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={t("options.title")}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-40 flex max-h-(--radix-popover-content-available-height) w-80 flex-col gap-3 overflow-y-auto rounded-panel border border-line bg-raised p-3.5 shadow-raised outline-none"
        >
          <Checkbox
            checked={choices.ignoreWhitespace}
            onCheckedChange={(ignoreWhitespace) => setChoices({ ignoreWhitespace })}
            label={t("options.whitespace")}
          />
          <Checkbox
            checked={choices.useIgnoreFile}
            onCheckedChange={(useIgnoreFile) => setChoices({ useIgnoreFile })}
            label={t("options.ignoreFile")}
            help={t("options.ignoreFileHelp")}
          />
          {mode === "guided" ? (
            <details>
              <summary className="cursor-pointer text-muted">{t("options.more")}</summary>
              <div className="mt-2 flex flex-col gap-3">{advanced}</div>
            </details>
          ) : (
            advanced
          )}
          {ignored.length > 0 && (
            <fieldset>
              <legend className="mb-1 font-medium">{t("options.ignored")}</legend>
              <ul className="flex flex-col gap-1">
                {ignored.map((oid) => (
                  <li key={oid} className="flex items-center gap-2">
                    <Sha value={oid} />
                    <IconButton
                      icon={X}
                      size="sm"
                      className="ml-auto"
                      label={t("options.restore", { hash: oid.slice(0, 8) })}
                      onClick={() =>
                        ignore(
                          repoId,
                          ignored.filter((item) => item !== oid),
                        )
                      }
                    />
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Legend() {
  const { t } = useTranslation("blame");
  return (
    <div className="flex items-center gap-1.5 text-subtle text-xs">
      <span>{t("legend.older")}</span>
      {Array.from({ length: AGES }, (_, age) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed scale
          key={age}
          aria-hidden
          className="inline-block h-3 w-5 border border-line border-l-accent"
          style={{ background: ageStyle(age).background, borderLeftWidth: ageStyle(age).bar }}
        />
      ))}
      <span>{t("legend.newer")}</span>
    </div>
  );
}

function Annotated({ repoId, step, model }: { repoId: RepoId; step: Step; model: BlameModel }) {
  const { t, i18n } = useTranslation("blame");
  const mode = useSettings((state) => state.mode);
  const [active, setActive] = useState(Math.min(model.lines.length, step.line) - 1);
  const handle = useRef<CodeLinesHandle>(null);
  const { go, back, ignore } = useBlameStore.getState();
  const session = useBlameStore((state) => state.repos[repoId] ?? emptySession);
  // Comes to the line asked for, and takes the keyboard.
  useEffect(() => handle.current?.reveal(step.line - 1), [step.line]);
  const now = Date.now();
  const previous = before(model, active);
  const origin = originOf(model, active);
  const goBefore = (index: number) => {
    const next = before(model, index);
    if (next) go(repoId, index + 1, next);
  };
  const canIgnore = origin && !origin.commit.isUncommitted && !session.ignored.includes(origin.commit.oid);
  const onKey = (event: KeyboardEvent, index: number) => {
    if (event.ctrlKey || event.metaKey) return false;
    if (event.key === "p") goBefore(index);
    else if (event.key === "Backspace" || (event.altKey && event.key === "ArrowLeft")) back(repoId);
    else return false;
    return true;
  };
  const who = (index: number) => {
    const found = originOf(model, index);
    if (!found) return "";
    if (found.commit.isUncommitted) return t("uncommitted");
    const when = formatRelative(new Date(found.commit.author.time * 1000), now, i18n.language);
    return `${found.commit.author.name}, ${when}, ${found.commit.subject}`;
  };

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col @min-[900px]:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 justify-end border-line border-b px-pad py-1">
            <Legend />
          </div>
          <CodeLines
            handle={handle}
            lines={model.text}
            path={step.path}
            label={t("grid", { path: displayPath(step.path) })}
            active={active}
            onActiveChange={setActive}
            onActivate={(index) => {
              const found = originOf(model, index);
              if (found && !found.commit.isUncommitted) showInHistory(repoId, found.commit.oid);
            }}
            onKey={onKey}
            describe={who}
            gutterWidth={mode === "compact" ? 220 : 264}
            renderGutter={(index) => <Gutter model={model} index={index} now={now} />}
            rowClassName={(index) =>
              startsHunk(model, index) && index > 0 ? "border-line border-t" : undefined
            }
          />
        </div>
        <Why
          repoId={repoId}
          model={model}
          index={active}
          onBefore={previous ? () => goBefore(active) : undefined}
          onIgnore={canIgnore ? () => ignore(repoId, [...session.ignored, origin.commit.oid]) : undefined}
        />
      </div>
    </div>
  );
}

function Gutter({ model, index, now }: { model: BlameModel; index: number; now: number }) {
  const { t, i18n } = useTranslation("blame");
  const mode = useSettings((state) => state.mode);
  const origin = originOf(model, index);
  if (!origin) return null;
  const { commit, line, hunk } = origin;
  const age = ageStyle(model.ages[hunk.commit] ?? 0);
  const mark = line.isUnblamable
    ? "unblamable"
    : line.isIgnored
      ? "ignored"
      : commit.isBoundary
        ? "boundary"
        : null;
  return (
    <div
      className="flex h-full items-center gap-1.5 overflow-hidden whitespace-nowrap border-accent px-1.5 font-sans text-xs"
      style={{ background: age.background, borderLeftStyle: "solid", borderLeftWidth: age.bar }}
    >
      {startsHunk(model, index) &&
        (commit.isUncommitted ? (
          <span className="truncate font-medium">{t("uncommitted")}</span>
        ) : (
          <>
            {mode === "visual" && <Avatar name={commit.author.name} size={16} />}
            <span className="font-mono text-muted">{commit.oid.slice(0, 7)}</span>
            <span className="min-w-0 flex-1 truncate" title={`${commit.author.name}\n${commit.subject}`}>
              {commit.author.name}
            </span>
            <span className="text-muted">
              {formatRelative(new Date(commit.author.time * 1000), now, i18n.language, true)}
            </span>
          </>
        ))}
      {mark && (
        <span className="ml-auto font-semibold text-modified" title={t(`mark.${mark}`)}>
          {mark === "ignored" ? "≈" : mark === "unblamable" ? "?" : "^"}
          <span className="sr-only">{t(`mark.${mark}`)}</span>
        </span>
      )}
    </div>
  );
}

/** Who, when and why for the line under the cursor. */
function Why({
  repoId,
  model,
  index,
  onBefore,
  onIgnore,
}: {
  repoId: RepoId;
  model: BlameModel;
  index: number;
  onBefore: (() => void) | undefined;
  onIgnore: (() => void) | undefined;
}) {
  const { t } = useTranslation("blame");
  const origin = originOf(model, index);
  const oid = origin && !origin.commit.isUncommitted ? origin.commit.oid : null;
  const detail = useCommit(repoId, oid);
  if (!origin) return null;
  const { commit, line, hunk } = origin;
  const target = {
    repoId,
    commits: [{ sha: commit.oid, subject: commit.subject, parents: detail.data?.commit.parents ?? [] }],
  };
  return (
    <aside
      aria-label={t("why", { number: line.number })}
      className="flex max-h-[38%] shrink-0 flex-col gap-2 overflow-auto border-line border-t bg-surface p-pad @min-[900px]:max-h-none @min-[900px]:w-80 @min-[900px]:border-t-0 @min-[900px]:border-l"
    >
      <p className="text-subtle text-xs">{t("why", { number: line.number })}</p>
      {commit.isUncommitted ? (
        <p>{t("uncommittedHelp")}</p>
      ) : (
        <>
          <h3 className="select-text text-pretty font-semibold">{commit.subject}</h3>
          <p className="text-muted text-sm">
            {commit.author.name} · <RelativeTime value={new Date(commit.author.time * 1000).toISOString()} />{" "}
            · <Sha value={commit.oid} />
          </p>
          {detail.data?.body && (
            <p className="select-text whitespace-pre-wrap text-pretty text-muted text-sm">
              {detail.data.body}
            </p>
          )}
        </>
      )}
      {hunk.path !== "" && (
        <p className="text-subtle text-xs">
          {t("origin", { number: line.originalNumber, path: displayPath(hunk.path) })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" icon={History} disabled={!onBefore} onClick={onBefore}>
          {t("before")}
        </Button>
        {oid && (
          <Button size="sm" icon={GitCommitVertical} onClick={() => showInHistory(repoId, oid)}>
            {t("showCommit")}
          </Button>
        )}
        {onIgnore && (
          <Button size="sm" variant="ghost" onClick={onIgnore}>
            {t("ignore")}
          </Button>
        )}
        {oid && (
          <Menu
            align="end"
            trigger={
              <IconButton icon={EllipsisVertical} size="sm" label={t("commitActions")} tooltip={false} />
            }
            entries={() => targetMenuEntries("commit", target)}
          />
        )}
      </div>
      {!onBefore && !commit.isUncommitted && <p className="text-subtle text-xs">{t("noBefore")}</p>}
      {onBefore && <Explain>{t("beforeHelp", { revision: revisionName(oid ?? "HEAD") })}</Explain>}
    </aside>
  );
}
