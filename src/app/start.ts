import { buildRegistry, loadFeatures, setRegistry } from "@/extensions/registry";
import { changeLanguage, startI18n } from "@/i18n";
import { watchRepositories } from "@/ipc/queries";
import { watchOperations } from "@/stores/operations";
import { startAppearance, useSettings } from "@/stores/settings";
import { shellFeature } from "./shellFeature";

/** Everything needed before the first render. Also used by the tests. */
export async function start(): Promise<void> {
  startAppearance();
  const [{ features }] = await Promise.all([loadFeatures(), startI18n(useSettings.getState().language)]);
  setRegistry(buildRegistry([shellFeature, ...features]));
  watchRepositories();
  watchOperations();
  useSettings.subscribe((state, previous) => {
    if (state.language !== previous.language) void changeLanguage(state.language);
  });
}
