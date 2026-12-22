import { Ban, SquareTerminal } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { CommandText } from "@/components/CommandPreview";
import { confirmDestructive } from "@/components/ConfirmDialog";
import { cn } from "@/components/cn";
import { EmptyState } from "@/components/Feedback";
import { Input } from "@/components/Input";
import { runOperation } from "@/extensions/actions";
import { runConsole } from "@/ipc/console";
import { describeError } from "@/ipc/errors";
import { cancelOperation } from "@/ipc/operation";
import { useRepository } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { addEntry, type ConsoleEntry, changeEntry, useConsole } from "@/stores/console";
import { useWorkspace } from "@/stores/workspace";
import { splitArguments } from "./arguments";

/** Any git command, on the repository of the tab. For what has no screen, and for those who prefer to type. */
export function Console() {
  const { t } = useTranslation("shell");
  const repo = useRepository(useWorkspace((state) => state.activeTab));
  if (!repo) return <EmptyState icon={SquareTerminal} title={t("home.choose")} />;
  return <RepoConsole key={repo.id} repo={repo} />;
}

function RepoConsole({ repo }: { repo: Repository }) {
  const { t } = useTranslation("shell");
  const all = useConsole((state) => state.entries);
  const entries = all.filter((entry) => entry.repoId === repo.id);
  const [line, setLine] = useState("");
  const [isUnclosed, setUnclosed] = useState(false);
  /** How far back in the past lines, 0 for the line being typed. */
  const back = useRef(0);
  const end = useRef<HTMLDivElement>(null);
  const running = entries.find((entry) => entry.status === "running");

  // biome-ignore lint/correctness/useExhaustiveDependencies: follows what is printed
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [all]);

  const submit = async (confirmed = false) => {
    const args = splitArguments(line);
    setUnclosed(args === null);
    if (!args || args.length === 0 || running) return;
    back.current = 0;
    setLine("");
    await run(args, line.trim(), confirmed);
  };

  const run = async (args: string[], typed: string, confirmed: boolean) => {
    let id = "";
    let needsConfirmation = false;
    await runOperation({
      repoId: repo.id,
      title: t("console.running"),
      run: async (opId) => {
        id = opId;
        addEntry({ opId, repoId: repo.id, line: typed });
        const { exitCode, truncated } = await runConsole(repo.id, opId, args, confirmed);
        changeEntry(opId, () => ({
          status: "done",
          exitCode,
          note: truncated ? t("console.truncated") : null,
        }));
      },
      refresh: ["status", "refs", "stash", "operation", "config"],
      onError: (error) => {
        needsConfirmation = error.kind === "confirmationRequired";
        const isCancelled = error.kind === "cancelled";
        changeEntry(id, () => ({
          status: isCancelled || needsConfirmation ? "cancelled" : "failed",
          note: isCancelled
            ? t("activity.cancelled")
            : needsConfirmation
              ? t("console.notRun")
              : `${describeError(error).title}\n${error.detail}`,
        }));
        return true;
      },
    });
    if (!needsConfirmation) return;
    const isSure = await confirmDestructive({
      title: t("console.confirmTitle"),
      description: t("console.confirmHelp"),
      losses: [],
      command: `git ${typed.replace(/^git\s+/, "")}`,
      confirmLabel: t("console.confirm"),
    });
    if (isSure) await run(args, typed, true);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
    if (step === 0) return;
    const lines = [...new Set(entries.map((entry) => entry.line))];
    back.current = Math.min(Math.max(back.current + step, 0), lines.length);
    setLine(lines.at(-back.current) && back.current > 0 ? (lines.at(-back.current) as string) : "");
    event.preventDefault();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        role="log"
        aria-label={t("console.output")}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable from the keyboard
        tabIndex={0}
        className="min-h-0 flex-1 select-text overflow-auto px-pad py-2 font-mono text-sm focus-visible:-outline-offset-2"
      >
        {entries.length === 0 && <p className="font-sans text-muted">{t("console.help")}</p>}
        {entries.map((entry) => (
          <Entry key={entry.opId} entry={entry} />
        ))}
        <div ref={end} />
      </div>
      <form
        className="flex shrink-0 items-center gap-2 border-line border-t px-pad py-2 compact:py-1"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <span aria-hidden className="font-mono text-muted text-sm">
          git
        </span>
        <Input
          mono
          aria-label={t("console.label")}
          aria-invalid={isUnclosed}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="log --oneline -10"
          value={line}
          onChange={(event) => setLine(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {isUnclosed && <span className="shrink-0 text-danger text-sm">{t("console.unclosed")}</span>}
        {running ? (
          <Button size="sm" icon={Ban} onClick={() => void cancelOperation(running.opId)}>
            {t("components:cancel")}
          </Button>
        ) : (
          <Button size="sm" type="submit" disabled={line.trim() === ""}>
            {t("console.run")}
          </Button>
        )}
      </form>
    </div>
  );
}

function Entry({ entry: { line, output, exitCode, note } }: { entry: ConsoleEntry }) {
  const { t } = useTranslation("shell");
  return (
    <div className="mb-3">
      <p className="text-muted">
        <span aria-hidden>$ </span>
        <CommandText command={`git ${line.replace(/^git\s+/, "")}`} />
      </p>
      {output.map(({ stream, text }, i) => (
        <pre
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are only added at the end
          key={i}
          className={cn("whitespace-pre-wrap break-words", stream === "stderr" && "text-muted")}
        >
          {text}
        </pre>
      ))}
      {note && <p className="whitespace-pre-wrap font-sans text-muted">{note}</p>}
      {exitCode !== null && exitCode !== 0 && (
        <p className="font-sans text-removed">{t("activity.exitCode", { code: exitCode })}</p>
      )}
    </div>
  );
}
