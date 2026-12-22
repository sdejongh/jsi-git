import { CircleCheck, CircleX, FileUp, PackagePlus } from "lucide-react";
import { type DragEvent, useDeferredValue, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AmOptions } from "@/bindings/AmOptions";
import type { ApplyOptions } from "@/bindings/ApplyOptions";
import type { ApplyTarget } from "@/bindings/ApplyTarget";
import type { PatchCheck } from "@/bindings/PatchCheck";
import type { PatchSource } from "@/bindings/PatchSource";
import {
  Banner,
  Button,
  Checkbox,
  CommandPreview,
  cn,
  Disclosure,
  Field,
  FilePath,
  formatCommand,
  Input,
  openDialog,
  Segmented,
  Select,
  SkeletonRows,
  Textarea,
  toast,
} from "@/components";
import { navigate, runOperation, showConflicts, undoOperation } from "@/extensions";
import { applyMailbox, applyPatch, checkPatch } from "@/ipc/patch";
import { useRepoQuery } from "@/ipc/queries";
import type { Repository } from "@/ipc/types";
import { everything } from "@/sequencer/run";
import { explainVersion } from "@/sequencer/version";
import { useSettings } from "@/stores/settings";
import { Form } from "./Form";
import { countMails, isMailbox } from "./patch";
import { QuiltDialog } from "./QuiltDialog";

type Result = "commits" | "files";

/** Takes the changes of a patch, checked first: nothing changes until the button. */
export function ApplyTab({ repo }: { repo: Repository }) {
  const { t } = useTranslation("patches");
  const isGuided = useSettings((state) => state.mode === "guided");
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [wanted, setWanted] = useState<Result | null>(null);
  const [options, setOptions] = useState<ApplyOptions>({});
  const [mail, setMail] = useState<AmOptions>({ threeWay: true });
  const [isOver, setOver] = useState(false);
  const content = useDeferredValue(text);
  const canCommit = isMailbox(content);
  const result: Result = canCommit ? (wanted ?? "commits") : "files";
  const makesCommits = result === "commits";
  const isEmpty = content.trim() === "";
  const source: PatchSource = { type: "text", content };
  const checked: ApplyOptions = makesCommits ? { target: "both", threeWay: mail.threeWay } : options;
  const check = useRepoQuery(
    repo.id,
    "status",
    ["patchCheck", content, checked],
    () => checkPatch(repo.id, source, checked),
    { enabled: !isEmpty },
  );
  const isBusy = repo.operation !== null || repo.conflicts > 0;

  const read = async (files: FileList | File[]) => {
    const all = [...files];
    if (all.length === 0) return;
    // In the order of a series, whose names start with a number.
    all.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const texts = await Promise.all(all.map((file) => file.text()));
    setText(texts.map((one) => (one.endsWith("\n") ? one : `${one}\n`)).join(""));
    setNames(all.map(({ name }) => name));
  };

  const command = makesCommits
    ? formatCommand(
        "am",
        mail.threeWay && "--3way",
        mail.signoff && "--signoff",
        mail.keepCr && "--keep-cr",
        mail.noVerify && "--no-verify",
        ...names,
      )
    : formatCommand(
        "apply",
        options.target === "index" && "--cached",
        options.target === "both" && "--index",
        options.reverse && "--reverse",
        options.threeWay && "--3way",
        options.reject && "--reject",
        options.strip !== undefined && `-p${options.strip}`,
        ...names,
      );

  const finished = (title: string) => {
    toast({
      tone: "success",
      title,
      onUndo: () => void undoOperation(repo.id),
      untilPushed: makesCommits ? repo.id : undefined,
    });
    setText("");
    setNames([]);
  };
  const runMail = async () => {
    const outcome = await runOperation({
      repoId: repo.id,
      title: t("apply.runningCommits"),
      command,
      run: (opId) => applyMailbox(repo.id, source, mail, opId),
      refresh: everything,
      onError: explainVersion,
    });
    if (!outcome) return;
    if (outcome.type === "completed") {
      finished(t("apply.doneCommits", { count: countMails(content) }));
      return;
    }
    toast({ title: t("apply.stopped"), description: outcome.message });
    showConflicts(repo.id);
  };
  const runPatch = async () => {
    const outcome = await runOperation({
      repoId: repo.id,
      title: t("apply.runningFiles"),
      command,
      run: (opId) => applyPatch(repo.id, source, options, opId),
      refresh: ["status"],
      onError: explainVersion,
    });
    if (!outcome) return;
    if (outcome === "conflicts") {
      toast({ title: t("apply.conflicts"), onUndo: () => void undoOperation(repo.id) });
      showConflicts(repo.id);
      return;
    }
    if (outcome === "rejected") {
      toast({
        title: t("apply.rejected"),
        description: t("apply.rejectedHelp"),
        onUndo: () => void undoOperation(repo.id),
      });
    } else finished(t("apply.doneFiles", { count: check.data?.files.length ?? 0 }));
    navigate("changes", {}, repo.id);
  };
  // With these two, git copes with what does not apply as it is.
  const canForce = makesCommits ? mail.threeWay : options.threeWay || options.reject;
  const canRun = !isEmpty && !isBusy && check.data !== undefined && (check.data.applies || canForce);

  const flag = (name: "reverse" | "threeWay" | "reject") => (
    <Checkbox
      checked={options[name] ?? false}
      onCheckedChange={(value) => setOptions({ ...options, [name]: value })}
      label={t(`apply.${name}`)}
      help={t(`apply.${name}Help`)}
    />
  );
  const mailFlag = (name: "threeWay" | "signoff" | "keepCr" | "noVerify") => (
    <Checkbox
      checked={mail[name] ?? false}
      onCheckedChange={(value) => setMail({ ...mail, [name]: value })}
      label={t(`apply.${name}`)}
      help={t(`apply.${name}Help`)}
    />
  );
  return (
    <Form
      help={t("apply.help")}
      onSubmit={() => void (canRun && (makesCommits ? runMail() : runPatch()))}
      footer={
        <>
          <Button type="submit" variant="primary" icon={PackagePlus} disabled={!canRun}>
            {makesCommits
              ? t("apply.confirmCommits", { count: countMails(content) })
              : t("apply.confirmFiles")}
          </Button>
          {isBusy && <span className="text-muted text-sm">{t("apply.busy")}</span>}
        </>
      }
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for the button next to it */}
      <div
        className={cn("rounded-control", isOver && "outline-2 outline-focus outline-offset-4")}
        onDragOver={(event: DragEvent) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event: DragEvent) => {
          event.preventDefault();
          setOver(false);
          void read(event.dataTransfer.files);
        }}
      >
        <Field label={t("apply.text")} help={names.length > 0 ? names.join(", ") : t("apply.textHelp")}>
          <Textarea
            mono
            rows={8}
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setNames([]);
            }}
          />
        </Field>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label={t("apply.files")}
          accept=".patch,.diff,.mbox,.eml,.txt"
          onChange={(event) => {
            if (event.target.files) void read(event.target.files);
            // The same file can be chosen again.
            event.target.value = "";
          }}
        />
        <Button size="sm" icon={FileUp} className="mt-2" onClick={() => input.current?.click()}>
          {t("apply.files")}
        </Button>
      </div>
      {!isEmpty && canCommit && (
        <Field label={t("apply.result")} help={t(`apply.${result}Help`)} inline>
          <Segmented<Result>
            label={t("apply.result")}
            value={result}
            onValueChange={setWanted}
            options={[
              { value: "commits", label: t("apply.commits") },
              { value: "files", label: t("apply.filesOnly") },
            ]}
          />
        </Field>
      )}
      {!isEmpty &&
        (check.data ? (
          <Checked check={check.data} canForce={!!canForce} />
        ) : check.error ? (
          <Banner tone="danger" className="rounded-control" title={t("apply.unreadable")}>
            {check.error instanceof Error && check.error.message}
          </Banner>
        ) : (
          <SkeletonRows count={2} />
        ))}
      <Disclosure>
        {makesCommits ? (
          <>
            {mailFlag("threeWay")}
            {mailFlag("signoff")}
            {mailFlag("keepCr")}
            {mailFlag("noVerify")}
          </>
        ) : (
          <>
            <Field label={t("apply.target")} inline>
              <Select<ApplyTarget>
                className="w-64"
                value={options.target ?? "worktree"}
                onValueChange={(target) => setOptions({ ...options, target })}
                options={(["worktree", "both", "index"] as const).map((value) => ({
                  value,
                  label: t(`apply.targets.${value}`),
                }))}
              />
            </Field>
            {flag("reverse")}
            {flag("threeWay")}
            {flag("reject")}
            <Field label={t("apply.strip")} help={t("apply.stripHelp")} inline>
              <Input
                type="number"
                min={0}
                className="w-24"
                value={options.strip ?? ""}
                placeholder="1"
                onChange={(event) =>
                  setOptions({
                    ...options,
                    strip: event.target.value === "" ? undefined : Number(event.target.value),
                  })
                }
              />
            </Field>
          </>
        )}
        {!isGuided && (
          <Button
            size="sm"
            className="self-start"
            onClick={() => void openDialog(<QuiltDialog repoId={repo.id} />)}
          >
            {t("quilt.open")}
          </Button>
        )}
      </Disclosure>
      <CommandPreview command={command} />
    </Form>
  );
}

/** What the patch touches, before anything changes. */
function Checked({ check, canForce }: { check: PatchCheck; canForce: boolean }) {
  const { t } = useTranslation("patches");
  const { applies, files, problem } = check;
  const Icon = applies ? CircleCheck : CircleX;
  return (
    <section
      aria-live="polite"
      className={cn("rounded-control border", applies ? "border-line" : "border-danger")}
    >
      <h3 className="flex items-center gap-2 px-3 py-2 font-medium">
        <Icon className={cn("size-4 shrink-0", applies ? "text-added" : "text-danger")} aria-hidden />
        {t(applies ? "apply.applies" : "apply.fails", { count: files.length })}
      </h3>
      {!applies && (
        <div className="px-3 pb-2">
          <p className="text-pretty text-muted text-sm">
            {t(canForce ? "apply.failsForced" : "apply.failsHelp")}
          </p>
          {problem && (
            <pre className="mt-1.5 max-h-28 select-text overflow-auto rounded-control bg-sunken p-2 font-mono text-xs">
              {problem}
            </pre>
          )}
        </div>
      )}
      <ul className="max-h-48 overflow-y-auto border-line border-t px-3 py-1.5 text-sm">
        {files.map(({ path, added, removed }) => (
          <li key={path} className="flex min-w-0 items-center gap-2 py-0.5">
            <FilePath path={path} className="flex-1" />
            {added !== null && removed !== null ? (
              <span className="tabular shrink-0">
                <span className="text-added">+{added}</span> <span className="text-removed">−{removed}</span>
              </span>
            ) : (
              <span className="shrink-0 text-subtle">{t("binary")}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
