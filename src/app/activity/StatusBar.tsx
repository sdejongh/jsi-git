import { SquareTerminal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CommandText } from "@/components/CommandPreview";
import { useAppInfo } from "@/ipc/app";
import type { Repository } from "@/ipc/types";
import { isWrite, useOperations, useRunningOperation } from "@/stores/operations";
import { useUi } from "@/stores/ui";

/** Compact only: one line for what other modes show in larger places. */
export function StatusBar({ repo }: { repo: Repository | null }) {
  const { t } = useTranslation("shell");
  const running = useRunningOperation(repo?.id ?? null);
  const last = useOperations((state) => state.commands.find((command) => isWrite(command)));
  const activityOpen = useUi((state) => state.activityOpen);
  const set = useUi((state) => state.set);
  const { data: info } = useAppInfo();
  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-chrome-line border-t bg-chrome px-2 text-chrome-muted text-xs">
      <button
        type="button"
        aria-expanded={activityOpen}
        onClick={() => set({ activityOpen: !activityOpen })}
        className="flex h-full min-w-0 items-center gap-1.5 rounded-control px-1 hover:bg-chrome-hover hover:text-chrome-fg"
      >
        <SquareTerminal className="size-3.5 shrink-0" aria-hidden />
        <span className="sr-only">{t("activity.title")}</span>
        <span className="truncate">
          {running ? (
            `${running.title}${running.percent === null ? "" : ` ${running.percent}%`}`
          ) : last ? (
            <code>
              <CommandText command={last.record.command} />
            </code>
          ) : (
            t("activity.title")
          )}
        </span>
      </button>
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {repo && <span className="max-w-64 truncate max-[1100px]:hidden">{repo.path}</span>}
        {info?.git.type === "found" && <span>git {info.git.version}</span>}
      </div>
    </footer>
  );
}
