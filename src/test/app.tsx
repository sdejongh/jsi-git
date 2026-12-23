import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { App } from "@/app/App";
import { start } from "@/app/start";
import type { PlatformKind } from "@/bindings/forge/PlatformKind";
import { closeDialogs, OverlayHost } from "@/components/overlays";
import { clearToasts, Toaster } from "@/components/Toast";
import { TooltipProvider } from "@/components/Tooltip";
import { changeLanguage, type Language } from "@/i18n";
import { configureMock, resetMockState } from "@/ipc/mock";
import { queryClient } from "@/ipc/queries";
import { loadRegistry } from "@/ipc/repo";
import { getSettings } from "@/ipc/settings";
import { type Mode, settingsSaved, useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";

let started: Promise<void> | undefined;

export interface TestOptions {
  mode?: Mode;
  language?: Language;
  /** Repositories open in tabs; the first is active. "repo-1" has changes, "repo-2" has conflicts. */
  tabs?: string[];
  viewId?: string;
  /** An account on the server of the repositories, which then runs this platform. */
  account?: PlatformKind;
  /** The frozen tools, shown by default so that their tests keep running. */
  frozenTools?: boolean;
}

/** Loads the features and texts once, then resets the mock backend and the stores. */
export async function prepare({
  mode = "guided",
  language = "en",
  tabs = ["repo-1"],
  viewId,
  account,
  frozenTools = true,
}: TestOptions = {}) {
  started ??= start();
  await started;
  // What the previous test changed must not come back in this one.
  await settingsSaved();
  resetMockState();
  closeDialogs();
  clearToasts();
  const [active] = tabs;
  configureMock({
    settings: { interface: { mode, language, views: { frozenTools: { shown: frozenTools } } } },
    openTabs: tabs,
    views: active && viewId ? { [active]: viewId } : {},
    account,
  });
  queryClient.clear();
  const { interface: shown, ...sections } = await getSettings();
  useSettings.setState({ ...shown, ...sections });
  await changeLanguage(language);
  useWorkspace.setState({ closedTabs: [], selections: {}, repos: {} });
  // The tabs follow the list.
  await loadRegistry();
  useUi.setState({ paletteOpen: false, settingsPanel: null, cheatSheetOpen: false, activityOpen: false });
}

/** Renders the whole application on the mock backend. */
export async function renderApp(options?: TestOptions) {
  await prepare(options);
  return render(<App />);
}

/** Renders one component with what it needs from the shell: queries, texts, tooltips, dialogs and toasts. */
export async function renderInApp(ui: ReactNode, options?: TestOptions) {
  await prepare(options);
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {ui}
        <OverlayHost />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
