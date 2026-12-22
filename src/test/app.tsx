import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { App } from "@/app/App";
import { start } from "@/app/start";
import { OverlayHost } from "@/components/overlays";
import { Toaster } from "@/components/Toast";
import { TooltipProvider } from "@/components/Tooltip";
import { changeLanguage, type Language } from "@/i18n";
import { resetMockState } from "@/ipc/mock";
import { appKey, queryClient } from "@/ipc/queries";
import { getRegistry } from "@/ipc/repo";
import { type Mode, useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";

let started: Promise<void> | undefined;

export interface TestOptions {
  mode?: Mode;
  language?: Language;
  /** Repositories open in tabs; the first is active. "repo-1" has changes, "repo-2" has conflicts. */
  tabs?: string[];
  viewId?: string;
}

/** Loads the features and texts once, then resets the mock backend and the stores. */
export async function prepare({
  mode = "guided",
  language = "en",
  tabs = ["repo-1"],
  viewId,
}: TestOptions = {}) {
  started ??= start();
  await started;
  resetMockState();
  queryClient.clear();
  useSettings.setState({ mode, language, onboarded: true, dismissedTips: [] });
  await changeLanguage(language);
  const [active = null] = tabs;
  useWorkspace.setState({
    tabs,
    activeTab: active,
    closedTabs: [],
    selections: {},
    repos: active && viewId ? { [active]: { viewId, params: {} } } : {},
  });
  useUi.setState({ paletteOpen: false, settingsPanel: null, cheatSheetOpen: false, activityOpen: false });
  await queryClient.prefetchQuery({ queryKey: appKey("registry"), queryFn: getRegistry });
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
