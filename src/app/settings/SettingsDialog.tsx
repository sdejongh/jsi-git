import { SlidersHorizontal } from "lucide-react";
import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/components/Dialog";
import { ErrorBoundary } from "@/extensions/ErrorBoundary";
import { getRegistry } from "@/extensions/registry";
import { useUi } from "@/stores/ui";

/** Settings panels of the shell and of the features, applied as they are changed. */
export function SettingsDialog() {
  const { t } = useTranslation("shell");
  const panelId = useUi((state) => state.settingsPanel);
  const { openSettings, set } = useUi.getState();
  const panels = getRegistry().settings;
  const current = panels.find((panel) => panel.id === panelId) ?? panels[0];
  return (
    <Dialog
      open={panelId !== null}
      onOpenChange={(open) => !open && set({ settingsPanel: null })}
      size="xl"
      title={t("settings")}
      flush
    >
      <div className="flex h-[min(620px,calc(100vh-140px))] border-line border-t">
        <nav
          aria-label={t("settings")}
          className="flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-line border-r bg-canvas p-2.5 compact:w-40 compact:p-1.5"
        >
          {panels.map(({ id, title, icon: Icon = SlidersHorizontal }) => (
            <button
              key={id}
              type="button"
              aria-current={current?.id === id ? "page" : undefined}
              onClick={() => openSettings(id)}
              className="flex h-control shrink-0 items-center gap-2.5 rounded-control px-2.5 text-left text-muted hover:bg-hover hover:text-fg aria-[current=page]:bg-selected aria-[current=page]:font-semibold aria-[current=page]:text-fg"
            >
              <Icon className="size-icon shrink-0" aria-hidden />
              <span className="truncate">{t(title)}</span>
            </button>
          ))}
        </nav>
        <div key={current?.id} className="min-w-0 flex-1 overflow-y-auto p-7 compact:p-4">
          {current && (
            <ErrorBoundary>
              <Suspense>
                <current.component />
              </Suspense>
            </ErrorBoundary>
          )}
        </div>
      </div>
    </Dialog>
  );
}
