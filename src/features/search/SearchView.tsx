import { ChevronRight, FileSearch, History, Search, SearchX, TextSearch, TriangleAlert } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PatternSyntax } from "@/bindings/PatternSyntax";
import {
  Banner,
  Button,
  Checkbox,
  CommandPreview,
  cn,
  displayPath,
  EmptyState,
  Explain,
  Field,
  FilePath,
  formatCommand,
  Input,
  PanelHeader,
  Progress,
  Segmented,
  Select,
  VirtualList,
} from "@/components";
import { QueryError, RevisionPicker, revisionName } from "@/components/code";
import { targetMenuEntries, type ViewProps } from "@/extensions";
import { openFile, searchHistory, useIncomingParams } from "@/extensions/links";
import type { RepoId } from "@/ipc/types";
import { useDensity, useSettings } from "@/stores/settings";
import { excerpt, type Matching, matchRanges } from "./highlight";
import { type ResultRow, resultRows } from "./rows";
import {
  emptySearch,
  type Form,
  limits,
  pathspecsOf,
  patternInputId,
  useSearchStore,
  viewId,
  type Where,
} from "./store";

export default function SearchView({ repoId, params }: ViewProps) {
  const { t } = useTranslation("search");
  const tab = useSearchStore((state) => (state.repos[repoId] ?? emptySearch).form.tab);
  const edit = useSearchStore((state) => state.edit);
  useIncomingParams(repoId, viewId, params, ({ revision }) => {
    edit(repoId, {
      tab: "files",
      ...(typeof revision === "string" ? { where: "revision", revision } : { where: "worktree" }),
    });
    useSearchStore.getState().set(repoId, { results: null, ran: null, error: null, wasCancelled: false });
    document.getElementById(patternInputId)?.focus();
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("title")}
        actions={
          <Segmented
            label={t("tabs.label")}
            value={tab}
            onValueChange={(value) => edit(repoId, { tab: value })}
            options={[
              { value: "files", label: t("tabs.files"), icon: FileSearch },
              { value: "history", label: t("tabs.history"), icon: History },
            ]}
          />
        }
      />
      {tab === "files" ? <FilesSearch repoId={repoId} /> : <HistorySearchForm repoId={repoId} />}
    </div>
  );
}

const syntaxFlags: Record<PatternSyntax, string> = { fixed: "-F", regex: "-E", perl: "-P" };

function commandOf(form: Form) {
  const specs = pathspecsOf(form);
  return formatCommand(
    "grep",
    "-n",
    syntaxFlags[form.syntax],
    form.ignoreCase && "-i",
    form.wholeWords && "-w",
    form.context > 0 && `-C${form.context}`,
    form.submodules && "--recurse-submodules",
    "-e",
    form.pattern,
    (form.where === "untracked" || form.where === "ignored") && "--untracked",
    form.where === "ignored" && "--no-exclude-standard",
    form.where === "index" && "--cached",
    form.where === "revision" && form.revision,
    specs.length > 0 && "--",
    ...specs,
  );
}

function FilesSearch({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("search");
  const search = useSearchStore((state) => state.repos[repoId] ?? emptySearch);
  const { edit, run, cancel } = useSearchStore.getState();
  const { form, opId } = search;
  const mode = useSettings((state) => state.mode);
  const [isMoreShown, setMore] = useState(false);
  const isFolded = mode === "guided" && !isMoreShown;
  const change = (values: Partial<Form>) => edit(repoId, values);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(repoId);
  };

  return (
    <>
      <form
        onSubmit={submit}
        className="flex shrink-0 flex-col gap-2.5 border-line border-b px-pad py-3 compact:gap-1.5 compact:py-1.5"
      >
        <div className="flex gap-2">
          <Input
            id={patternInputId}
            mono
            autoFocus
            aria-label={t("pattern")}
            placeholder={t("pattern")}
            value={form.pattern}
            onChange={(event) => change({ pattern: event.target.value })}
            className="min-w-0 flex-1"
          />
          {opId ? (
            <Button onClick={() => cancel(repoId)}>{t("cancel")}</Button>
          ) : (
            <Button type="submit" variant="primary" icon={Search} disabled={form.pattern === ""}>
              {t("search")}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 compact:gap-x-3">
          <div className="flex items-center gap-2">
            <span className="text-muted text-sm">{t("where.label")}</span>
            <Select
              size="sm"
              label={t("where.label")}
              value={form.where}
              onValueChange={(where) => change({ where })}
              options={(["worktree", "untracked", "ignored", "index", "revision"] as Where[]).map(
                (value) => ({
                  value,
                  label: t(`where.${value}`),
                }),
              )}
            />
            {form.where === "revision" && (
              <RevisionPicker
                repoId={repoId}
                value={form.revision}
                onChange={(revision) => revision && change({ revision })}
                label={t("where.version")}
                className="max-w-52"
              />
            )}
          </div>
          <Checkbox
            checked={form.ignoreCase}
            onCheckedChange={(ignoreCase) => change({ ignoreCase })}
            label={t("ignoreCase")}
          />
          <Checkbox
            checked={form.wholeWords}
            onCheckedChange={(wholeWords) => change({ wholeWords })}
            label={t("wholeWords")}
          />
          <Checkbox
            checked={form.syntax !== "fixed"}
            onCheckedChange={(on) => change({ syntax: on ? "regex" : "fixed" })}
            label={t("regex")}
          />
          {mode === "guided" && (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={isMoreShown}
              onClick={() => setMore(!isMoreShown)}
            >
              <ChevronRight className={cn("size-3.5", isMoreShown && "rotate-90")} aria-hidden />
              {t("more")}
            </Button>
          )}
        </div>
        {!isFolded && (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] items-end gap-3 compact:gap-2">
            <Field label={t("include")} help={mode === "guided" ? t("includeHelp") : undefined}>
              <Input
                mono
                value={form.include}
                placeholder="*.rs, docs/"
                onChange={(event) => change({ include: event.target.value })}
              />
            </Field>
            <Field label={t("exclude")} help={mode === "guided" ? t("excludeHelp") : undefined}>
              <Input
                mono
                value={form.exclude}
                placeholder="vendor/"
                onChange={(event) => change({ exclude: event.target.value })}
              />
            </Field>
            <Field label={t("context")}>
              <Select
                value={String(form.context)}
                onValueChange={(context) => change({ context: Number(context) })}
                options={[0, 2, 5, 10].map((count) => ({
                  value: String(count),
                  label: t("contextLines", { count }),
                }))}
              />
            </Field>
            <div className="flex flex-col gap-1">
              <Checkbox
                checked={form.syntax === "perl"}
                onCheckedChange={(on) => change({ syntax: on ? "perl" : "regex" })}
                label={t("perl")}
              />
              <Checkbox
                checked={form.submodules}
                onCheckedChange={(submodules) => change({ submodules })}
                label={t("submodules")}
              />
            </div>
          </div>
        )}
        {form.pattern !== "" && <CommandPreview command={commandOf(form)} />}
      </form>
      <Results repoId={repoId} />
    </>
  );
}

function Results({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("search");
  const { opId, results, error, ran, limit, wasCancelled, closed } = useSearchStore(
    (state) => state.repos[repoId] ?? emptySearch,
  );
  const { run, set } = useSearchStore.getState();
  const { row: rowHeight } = useDensity();
  const [active, setActive] = useState<string[]>([]);
  const rows = useMemo(() => (results ? resultRows(results, closed) : []), [results, closed]);

  if (opId) {
    return (
      <div className="flex flex-col gap-2 p-pad" role="status">
        <p className="text-muted">{t("searching")}</p>
        <Progress value={null} label={t("searching")} />
      </div>
    );
  }
  if (error) return <QueryError error={error} onRetry={() => void run(repoId)} />;
  if (wasCancelled) return <EmptyState title={t("cancelled")} />;
  if (!results || !ran) {
    return (
      <EmptyState
        icon={TextSearch}
        title={t("start")}
        description={t("startHelp")}
        guidance={t("startGuidance")}
      />
    );
  }
  if (results.files.length === 0) {
    return <EmptyState icon={SearchX} title={t("nothing")} description={t("nothingHelp")} />;
  }

  // The index has no view of its own: its results open in the working tree.
  const revision = ran.where === "revision" ? ran.revision : null;
  const toggle = (path: string) => {
    const next = new Set(closed);
    if (!next.delete(path)) next.add(path);
    set(repoId, { closed: next });
  };
  const open = (row: ResultRow) =>
    openFile(repoId, { path: row.path, revision, line: row.type === "line" ? row.line.number : undefined });
  const menu = ([row]: ResultRow[]) =>
    row
      ? targetMenuEntries("file", {
          repoId,
          area: "revision",
          sha: revision ?? undefined,
          files: [{ path: row.path, kind: "modified", ...{ origPath: null, originalPath: null } }],
        })
      : [];
  const next = limits.find((value) => value > limit);

  return (
    <>
      <p role="status" className="shrink-0 px-pad py-1.5 text-muted text-sm compact:py-1">
        {t("summary", { count: results.matches, files: t("summaryFiles", { count: results.files.length }) })}
        {ran.where === "revision" && ` ${t("summaryAt", { revision: revisionName(ran.revision) })}`}
      </p>
      {results.truncated && (
        <Banner
          tone="warning"
          icon={TriangleAlert}
          title={t("truncated", { count: results.matches })}
          actions={
            next && (
              <Button size="sm" onClick={() => void run(repoId, next)}>
                {t("showMore", { count: next })}
              </Button>
            )
          }
        >
          {next ? t("truncatedHelp") : t("truncatedLast")}
        </Banner>
      )}
      <Explain className="px-pad pb-1">{t("openHelp")}</Explain>
      <VirtualList
        items={rows}
        getKey={(row) => row.key}
        label={t("results")}
        rowHeight={rowHeight <= 26 ? 22 : 28}
        selectedKeys={active}
        onSelectionChange={setActive}
        onActivate={open}
        contextMenu={menu}
        keyTarget={(event, row) => {
          // Left and Right close and open a file, as in a tree.
          if (row.type !== "file" || (event.key !== "ArrowLeft" && event.key !== "ArrowRight"))
            return undefined;
          if (closed.has(row.path) !== (event.key === "ArrowRight")) return null;
          toggle(row.path);
          return null;
        }}
        className="border-line border-t"
        renderRow={(row) =>
          row.type === "file" ? (
            <span className="flex min-w-0 flex-1 items-center gap-2">
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: Left and Right do the same from the keyboard */}
              {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer shortcut */}
              <span className="rounded p-0.5 text-subtle hover:text-fg" onClick={() => toggle(row.path)}>
                <ChevronRight className={cn("size-3.5", !closed.has(row.path) && "rotate-90")} aria-hidden />
              </span>
              <FilePath path={row.path} className="min-w-0 flex-1 font-semibold" />
              <span className="tabular shrink-0 text-sm text-subtle">
                {t("inFile", { count: row.matches })}
              </span>
            </span>
          ) : (
            <Line row={row} matching={ran} />
          )
        }
      />
    </>
  );
}

function Line({ row, matching }: { row: Extract<ResultRow, { type: "line" }>; matching: Matching }) {
  const { number, column, text } = row.line;
  const isMatch = column !== null;
  const shown = excerpt(text, isMatch ? matchRanges(text, matching, column) : []);
  const pieces: { key: number; text: string; isHit: boolean }[] = [];
  let at = 0;
  for (const [start, end] of shown.ranges) {
    if (start > at) pieces.push({ key: at, text: shown.text.slice(at, start), isHit: false });
    pieces.push({ key: start, text: shown.text.slice(start, end), isHit: true });
    at = end;
  }
  pieces.push({ key: at, text: shown.text.slice(at), isHit: false });
  return (
    <span
      className={cn(
        "flex min-w-0 flex-1 items-center gap-3 self-stretch font-mono text-sm",
        row.isAfterGap && "border-line border-t border-dashed",
      )}
    >
      <span className={cn("tabular w-12 shrink-0 text-right", isMatch ? "text-fg" : "text-subtle")}>
        {number}
      </span>
      <span className={cn("min-w-0 flex-1 truncate whitespace-pre", !isMatch && "text-subtle")}>
        {shown.cutStart && "…"}
        {pieces.map((piece) =>
          piece.isHit ? (
            <mark
              key={piece.key}
              className="rounded-[2px] bg-modified-soft font-semibold text-fg underline decoration-modified decoration-2 underline-offset-2"
            >
              {displayPath(piece.text.replaceAll("\t", "    "))}
            </mark>
          ) : (
            <span key={piece.key}>{piece.text.replaceAll("\t", "    ")}</span>
          ),
        )}
        {shown.cutEnd && "…"}
      </span>
    </span>
  );
}

/** The history has its own search, in its view: this only leads there. */
function HistorySearchForm({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("search");
  const [text, setText] = useState("");
  const [content, setContent] = useState("");
  const [contentMode, setMode] = useState<"occurrences" | "changedLines">("occurrences");
  const [path, setPath] = useState("");
  const isReady = text.trim() !== "" || content !== "" || path.trim() !== "";
  const command = formatCommand(
    "log",
    "--all",
    text && `--grep=${text}`,
    content && `${contentMode === "occurrences" ? "-S" : "-G"}${content}`,
    path && "--",
    path,
  );
  return (
    <form
      className="flex min-h-0 max-w-2xl flex-col gap-4 overflow-auto p-pad compact:gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (isReady) searchHistory(repoId, { text, content, contentMode, path });
      }}
    >
      <p className="text-pretty text-muted">{t("history.intro")}</p>
      <Field label={t("history.message")}>
        <Input value={text} onChange={(event) => setText(event.target.value)} />
      </Field>
      <Field label={t("history.content")} help={t(`history.${contentMode}Help`)}>
        <Input mono value={content} onChange={(event) => setContent(event.target.value)} />
      </Field>
      <Segmented
        className="self-start"
        label={t("history.mode")}
        value={contentMode}
        onValueChange={setMode}
        options={[
          { value: "occurrences", label: t("history.occurrences") },
          { value: "changedLines", label: t("history.changedLines") },
        ]}
      />
      <Field label={t("history.path")} optional>
        <Input mono value={path} onChange={(event) => setPath(event.target.value)} />
      </Field>
      {isReady && <CommandPreview command={command} />}
      <Button type="submit" variant="primary" icon={History} disabled={!isReady} className="self-start">
        {t("history.go")}
      </Button>
    </form>
  );
}
