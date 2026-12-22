import {
  Ban,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  Clock,
  LoaderCircle,
  SquareTerminal,
  X,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/components/Button";
import { CommandText } from "@/components/CommandPreview";
import { cn } from "@/components/cn";
import { EmptyState, Progress } from "@/components/Feedback";
import { Tabs } from "@/components/Tabs";
import { Checkbox } from "@/components/Toggle";
import { VirtualList } from "@/components/VirtualList";
import { describeError } from "@/ipc/errors";
import { cancelOperation } from "@/ipc/operation";
import { useRegistry } from "@/ipc/repo";
import type { LoggedCommand } from "@/ipc/types";
import { isActive, isWrite, type Operation, useOperations } from "@/stores/operations";
import { useUi } from "@/stores/ui";
import { Console } from "./Console";
import { phaseLabel } from "./phase";

/** Running and past operations, and every git command the application ran. */
export function ActivityPanel() {
  const { t } = useTranslation("shell");
  const { operations, commands, clear } = useOperations();
  const tab = useUi((state) => state.activityTab);
  const set = useUi((state) => state.set);
  const running = operations.filter(isActive).length;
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
        value={tab}
        onValueChange={(activityTab) => set({ activityTab })}
        items={[
          {
            value: "operations",
            label: t("activity.operations"),
            count: running,
            content: <Operations operations={operations} />,
          },
          { value: "commands", label: t("activity.commands"), content: <Commands commands={commands} /> },
          { value: "console", label: t("console.title"), content: <Console /> },
        ]}
      />
    </section>
  );
}

const statusIcon: Record<Operation["status"], ReactNode> = {
  queued: <Clock className="size-icon shrink-0 text-subtle" aria-hidden />,
  running: <LoaderCircle className="size-icon shrink-0 animate-spin text-accent-text" aria-hidden />,
  done: <CircleCheck className="size-icon shrink-0 text-added" aria-hidden />,
  failed: <CircleAlert className="size-icon shrink-0 text-removed" aria-hidden />,
  cancelled: <CircleSlash className="size-icon shrink-0 text-subtle" aria-hidden />,
};

function useRepoName() {
  const { data } = useRegistry();
  return (repoId: string | null) => data.repositories.find((repo) => repo.id === repoId)?.name ?? "";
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
              {operation.status === "running"
                ? [phaseLabel(operation), operation.throughput].filter(Boolean).join(" · ")
                : t(`activity.${operation.status}`)}
              {operation.endedAt !== null && ` · ${duration(operation.endedAt - operation.startedAt)}`}
            </span>
            {isActive(operation) && (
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

const keyOf = (command: LoggedCommand) => String(command.record.id);

function Commands({ commands: all }: { commands: LoggedCommand[] }) {
  const { t, i18n } = useTranslation("shell");
  const repoName = useRepoName();
  const duration = useDuration();
  const [selected, setSelected] = useState<string | null>(null);
  const [showReads, setShowReads] = useState(false);
  const commands = useMemo(() => (showReads ? all : all.filter(isWrite)), [all, showReads]);
  const stderr = commands.find((command) => keyOf(command) === selected)?.record.result?.stderr;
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
            ? [
                {
                  id: "copy",
                  label: t("activity.copyCommand"),
                  onSelect: () => void navigator.clipboard.writeText(command.record.command),
                },
              ]
            : []
        }
        empty={<EmptyState icon={SquareTerminal} title={t("activity.noCommands")} />}
        renderRow={({ repoId, record: { command, startedAt, result } }) => {
          const ok = result?.exitCode === 0;
          const status =
            result === null
              ? t("activity.running")
              : result.cancelled
                ? t("activity.cancelled")
                : t("activity.exitCode", { code: result.exitCode ?? "?" });
          return (
            <div className="flex min-w-0 flex-1 items-center gap-3 text-sm">
              <span className="tabular w-16 shrink-0 text-subtle">
                {new Date(startedAt).toLocaleTimeString(i18n.language)}
              </span>
              <span
                role="img"
                aria-label={status}
                title={status}
                className={cn(
                  "w-4 shrink-0 text-center",
                  result === null ? "text-subtle" : ok ? "text-added" : "text-removed",
                )}
              >
                {result === null ? "…" : ok ? "✓" : "✕"}
              </span>
              <code className="min-w-0 flex-1 truncate text-muted">
                <CommandText command={command} />
              </code>
              <span className="max-w-40 truncate text-subtle">{repoName(repoId)}</span>
              <span className="tabular w-16 shrink-0 text-right text-subtle">
                {result && duration(result.durationMs)}
              </span>
            </div>
          );
        }}
      />
      {stderr && (
        <code className="block max-h-32 shrink-0 select-text overflow-auto whitespace-pre-wrap border-line border-t bg-sunken px-pad py-2 text-muted">
          {stderr}
        </code>
      )}
      <div className="flex shrink-0 items-center border-line border-t px-pad py-1.5 text-sm compact:py-0.5">
        <Checkbox checked={showReads} onCheckedChange={setShowReads} label={t("activity.showInternal")} />
      </div>
    </div>
  );
}
