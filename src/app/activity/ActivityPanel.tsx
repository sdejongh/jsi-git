import { Ban, CircleAlert, CircleCheck, CircleSlash, LoaderCircle, SquareTerminal, X } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/components/Button";
import { CommandText, formatCommand } from "@/components/CommandPreview";
import { cn } from "@/components/cn";
import { EmptyState, Progress } from "@/components/Feedback";
import { Tabs } from "@/components/Tabs";
import { VirtualList } from "@/components/VirtualList";
import { describeError } from "@/ipc/errors";
import { cancelOperation } from "@/ipc/operation";
import { useRegistry } from "@/ipc/repo";
import type { GitCommandEvent } from "@/ipc/types";
import { type Operation, useOperations } from "@/stores/operations";
import { useUi } from "@/stores/ui";

/** Running and past operations, and every git command the application ran. */
export function ActivityPanel() {
  const { t } = useTranslation("shell");
  const { operations, commands, clear } = useOperations();
  const set = useUi((state) => state.set);
  const running = operations.filter((operation) => operation.status === "running").length;
  return (
    <section aria-label={t("activity.title")} className="relative flex min-h-0 flex-1 flex-col bg-surface">
      <div className="absolute top-0 right-2 z-10 flex h-control items-center gap-1">
        <Button size="sm" variant="ghost" onClick={clear}>
          {t("activity.clear")}
        </Button>
        <IconButton
          size="sm"
          icon={X}
          label={t("components:closePanel")}
          shortcut="mod+j"
          onClick={() => set({ activityOpen: false })}
        />
      </div>
      <Tabs
        label={t("activity.title")}
        items={[
          {
            value: "operations",
            label: t("activity.operations"),
            count: running,
            content: <Operations operations={operations} />,
          },
          { value: "commands", label: t("activity.commands"), content: <Commands commands={commands} /> },
        ]}
      />
    </section>
  );
}

const statusIcon: Record<Operation["status"], ReactNode> = {
  running: <LoaderCircle className="size-icon shrink-0 animate-spin text-accent-text" aria-hidden />,
  done: <CircleCheck className="size-icon shrink-0 text-added" aria-hidden />,
  failed: <CircleAlert className="size-icon shrink-0 text-removed" aria-hidden />,
  cancelled: <CircleSlash className="size-icon shrink-0 text-subtle" aria-hidden />,
};

function useRepoName() {
  const { data } = useRegistry();
  return (repoId: string | null) => data.repos.find((repo) => repo.id === repoId)?.name ?? "";
}

function useDuration() {
  const { i18n } = useTranslation();
  const seconds = useMemo(
    () => new Intl.NumberFormat(i18n.language, { style: "unit", unit: "second", maximumFractionDigits: 1 }),
    [i18n.language],
  );
  const milliseconds = useMemo(
    () => new Intl.NumberFormat(i18n.language, { style: "unit", unit: "millisecond" }),
    [i18n.language],
  );
  return (ms: number) => (ms < 1000 ? milliseconds.format(Math.round(ms)) : seconds.format(ms / 1000));
}

function Operations({ operations }: { operations: Operation[] }) {
  const { t } = useTranslation("shell");
  const repoName = useRepoName();
  const duration = useDuration();
  if (operations.length === 0) {
    return <EmptyState title={t("activity.noOperations")} description={t("activity.noOperationsHelp")} />;
  }
  return (
    <ul className="divide-y divide-line">
      {operations.map((operation) => (
        <li key={operation.opId} className="px-pad py-2.5 compact:py-1.5">
          <div className="flex items-center gap-3">
            {statusIcon[operation.status]}
            <span className="min-w-0 truncate font-medium">{operation.title}</span>
            <span className="truncate text-muted text-sm">{repoName(operation.repoId)}</span>
            <span className="tabular ml-auto shrink-0 text-muted text-sm">
              {operation.status === "running" ? operation.phase : t(`activity.${operation.status}`)}
              {operation.endedAt !== null && ` · ${duration(operation.endedAt - operation.startedAt)}`}
            </span>
            {operation.status === "running" && (
              <Button size="sm" icon={Ban} onClick={() => void cancelOperation(operation.opId)}>
                {t("components:cancel")}
              </Button>
            )}
          </div>
          {operation.status === "running" && (
            <Progress className="mt-2 ml-[29px] w-auto" value={operation.percent} label={operation.title} />
          )}
          {operation.command && (
            <code className="mt-1 ml-[29px] block select-text truncate text-muted">
              <CommandText command={operation.command} />
            </code>
          )}
          {operation.error && (
            <div className="mt-2 ml-[29px] rounded-control bg-removed-soft px-3 py-2 text-sm">
              <p>{describeError(operation.error).help}</p>
              <code className="mt-1.5 block select-text whitespace-pre-wrap text-removed">
                {operation.error.detail}
              </code>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

const keyOf = (command: GitCommandEvent) => command.id;

function Commands({ commands }: { commands: GitCommandEvent[] }) {
  const { t, i18n } = useTranslation("shell");
  const repoName = useRepoName();
  const duration = useDuration();
  const [selected, setSelected] = useState<string | null>(null);
  const current = commands.find((command) => command.id === selected);
  const copy = (command: GitCommandEvent) => navigator.clipboard.writeText(formatCommand(...command.args));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <VirtualList
        items={commands}
        getKey={keyOf}
        label={t("activity.commands")}
        rowHeight={26}
        onSelectionChange={(_, key) => setSelected(key)}
        contextMenu={([command]) =>
          command
            ? [{ id: "copy", label: t("activity.copyCommand"), onSelect: () => void copy(command) }]
            : []
        }
        empty={<EmptyState icon={SquareTerminal} title={t("activity.noCommands")} />}
        renderRow={(command) => (
          <div className="flex min-w-0 flex-1 items-center gap-3 text-sm">
            <span className="tabular w-16 shrink-0 text-subtle">
              {new Date(command.startedAt).toLocaleTimeString(i18n.language)}
            </span>
            <span
              className={cn(
                "w-4 shrink-0 text-center",
                command.exitCode === 0 ? "text-added" : "text-removed",
              )}
              title={t("activity.exitCode", { code: command.exitCode ?? "?" })}
            >
              {command.exitCode === 0 ? "✓" : "✕"}
            </span>
            <code className="min-w-0 flex-1 truncate text-muted">
              <CommandText command={formatCommand(...command.args)} />
            </code>
            <span className="max-w-40 truncate text-subtle">{repoName(command.repoId)}</span>
            <span className="tabular w-16 shrink-0 text-right text-subtle">
              {duration(command.durationMs)}
            </span>
          </div>
        )}
      />
      {current?.stderr && (
        <code className="block max-h-32 shrink-0 select-text overflow-auto whitespace-pre-wrap border-line border-t bg-sunken px-pad py-2 text-removed">
          {current.stderr}
        </code>
      )}
    </div>
  );
}
