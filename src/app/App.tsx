import { QueryClientProvider } from "@tanstack/react-query";
import { Suspense } from "react";
import { OverlayHost } from "@/components/overlays";
import { Toaster } from "@/components/Toast";
import { TooltipProvider } from "@/components/Tooltip";
import { ErrorBoundary } from "@/extensions/ErrorBoundary";
import { frozenPreference } from "@/extensions/frozen";
import { getRegistry } from "@/extensions/registry";
import { queryClient } from "@/ipc/queries";
import { RunningCard } from "./activity/RunningCard";
import { CommandPalette } from "./palette/CommandPalette";
import { Shell } from "./Shell";
import { SettingsDialog } from "./settings/SettingsDialog";
import { CheatSheet } from "./shortcuts/CheatSheet";
import { useShortcuts } from "./shortcuts/useShortcuts";

export function App() {
  useShortcuts();
  // Showing or hiding the frozen tools rebuilds the registry: the shell starts again from it.
  const { shown } = frozenPreference.use();
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={350} skipDelayDuration={200}>
        <Shell key={String(shown)} />
        <RunningCard />
        <CommandPalette />
        <SettingsDialog />
        <CheatSheet />
        <OverlayHost />
        <Toaster />
        {getRegistry().background.map((Background, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed at startup
          <ErrorBoundary key={i} fallback={null}>
            <Suspense>
              <Background />
            </Suspense>
          </ErrorBoundary>
        ))}
      </TooltipProvider>
    </QueryClientProvider>
  );
}
