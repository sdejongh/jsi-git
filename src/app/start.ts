import { reportError } from "@/extensions/actions";
import { frozenPreference } from "@/extensions/frozen";
import { buildRegistry, loadFeatures, setRegistry } from "@/extensions/registry";
import { changeLanguage, startI18n, translateOr } from "@/i18n";
import { loadAppInfo } from "@/ipc/app";
import { watchRepositories } from "@/ipc/queries";
import { watchConsole } from "@/stores/console";
import { watchOperations } from "@/stores/operations";
import { watchPrompts } from "@/stores/prompts";
import { loadSettings, startAppearance, useSettings } from "@/stores/settings";
import { loadWorkspace } from "@/stores/workspace";
import { onWriteError } from "@/stores/writer";
import { watchPushes } from "./pushes";
import { shellFeature } from "./shellFeature";

/** What an operation that did not start in this page is about. */
const titleOf = (name: string) => translateOr(`shell:activity.names.${name}`, "shell:activity.names.other");

/**
 * Everything needed before the first render, so that the window never shows a wrong theme, mode or language,
 * nor an empty list. Also used by the tests.
 */
export async function start(): Promise<void> {
  onWriteError(reportError);
  watchRepositories();
  watchConsole();
  watchPushes();
  const [{ features }] = await Promise.all([
    loadFeatures(),
    loadSettings().then(async () => {
      startAppearance();
      await startI18n(useSettings.getState().language);
    }),
    // Without them the shell says what is wrong.
    loadAppInfo().catch(() => {}),
    loadWorkspace().catch(() => {}),
  ]);
  const register = () => setRegistry(buildRegistry([shellFeature, ...features]));
  register();
  let shown = frozenPreference.get().shown;
  useSettings.subscribe((state, previous) => {
    if (frozenPreference.get().shown !== shown) {
      shown = !shown;
      register();
    }
    if (state.language !== previous.language) void changeLanguage(state.language);
  });
  void watchOperations(titleOf).catch(reportError);
  void watchPrompts().catch(reportError);
}
