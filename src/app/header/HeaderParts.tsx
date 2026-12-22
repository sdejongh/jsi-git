import { Activity, EllipsisVertical, Redo2, Search, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@/components/Button";
import { cn } from "@/components/cn";
import { Kbd } from "@/components/Kbd";
import { Menu } from "@/components/Menu";
import { targetMenuEntries } from "@/extensions/targets";
import { redoOperation, undoLabel, undoOperation } from "@/extensions/undo";
import { useUndoState } from "@/ipc/operation";
import type { Repository } from "@/ipc/types";
import { useRunningOperation } from "@/stores/operations";
import { useUi } from "@/stores/ui";

type Tone = "ghost" | "chrome";

export function UndoButtons({ repo, tone = "ghost" }: { repo: Repository; tone?: Tone }) {
  const { t } = useTranslation("shell");
  const { data } = useUndoState(repo.id);
  return (
    <>
      <IconButton
        icon={Undo2}
        variant={tone}
        label={
          data?.undo
            ? t("undo.undoAction", { action: undoLabel(data.undo, data.entries) })
            : t("undo.nothing")
        }
        shortcut={data?.undo ? "mod+z" : undefined}
        disabled={!data?.undo}
        onClick={() => void undoOperation(repo.id)}
      />
      {data?.redo && (
        <IconButton
          icon={Redo2}
          variant={tone}
          label={t("undo.redoAction", { action: undoLabel(data.redo, data.entries) })}
          shortcut="mod+shift+z"
          onClick={() => void redoOperation(repo.id)}
        />
      )}
    </>
  );
}

export function RepoMenuButton({ repo, tone = "ghost" }: { repo: Repository; tone?: Tone }) {
  const { t } = useTranslation("shell");
  return (
    <Menu
      align="end"
      trigger={<IconButton icon={EllipsisVertical} variant={tone} label={t("moreActions")} tooltip={false} />}
      entries={() => targetMenuEntries("repository", { repo })}
    />
  );
}

export function ActivityButton({ tone = "ghost" }: { tone?: Tone }) {
  const { t } = useTranslation("shell");
  const open = useUi((state) => state.activityOpen);
  const set = useUi((state) => state.set);
  return (
    <IconButton
      icon={Activity}
      variant={tone}
      pressed={open}
      label={t("activity.title")}
      shortcut="mod+j"
      onClick={() => set({ activityOpen: !open })}
    />
  );
}

/** Looks like a field because it answers questions as well as it runs commands. */
export function PaletteButton({ tone = "ghost", className }: { tone?: Tone; className?: string }) {
  const { t } = useTranslation("shell");
  const openPalette = useUi((state) => state.openPalette);
  return (
    <button
      type="button"
      onClick={() => openPalette()}
      className={cn(
        "flex h-control min-w-0 shrink items-center gap-2 rounded-control border px-2.5 text-sm",
        tone === "chrome"
          ? "border-transparent bg-chrome-hover text-chrome-muted hover:text-chrome-fg"
          : "border-line bg-sunken text-muted hover:border-line-control hover:text-fg",
        className,
      )}
    >
      <Search className="size-icon shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-left">{t("palette.open")}</span>
      <Kbd binding="mod+k" className="max-[1300px]:hidden" />
    </button>
  );
}

/** A thin line at the bottom of the header while something runs in this repository. */
export function HeaderProgress({ repo }: { repo: Repository }) {
  const operation = useRunningOperation(repo.id);
  if (!operation) return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 -bottom-px z-10 h-0.5 overflow-hidden">
      <div
        className={cn(
          "h-full bg-focus",
          operation.percent === null
            ? "w-1/3 animate-[indeterminate_1.2s_linear_infinite]"
            : "transition-[width] duration-200",
        )}
        style={operation.percent === null ? undefined : { width: `${operation.percent}%` }}
      />
    </div>
  );
}
