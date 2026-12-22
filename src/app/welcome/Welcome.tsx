import { FolderDown, FolderPlus, FolderSearch } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { hasCommand, runCommand } from "@/extensions/actions";
import { useSettings } from "@/stores/settings";
import { Logo } from "../Logo";
import { ModePicker } from "../settings/ModePicker";
import { LanguagePicker, ThemePicker } from "../settings/panels";

const starts = [
  { id: "repo.add", key: "open", icon: FolderSearch },
  { id: "repo.clone", key: "clone", icon: FolderDown },
  { id: "repo.create", key: "create", icon: FolderPlus },
] as const;

/** First run: how the application should look, then the first repository. Everything can be changed later. */
export function Welcome({ hasRepositories }: { hasRepositories: boolean }) {
  const { t } = useTranslation("welcome");
  const set = useSettings((state) => state.set);
  const finish = () => set({ onboarded: true });
  return (
    <main className="h-full overflow-y-auto bg-canvas">
      <div className="mx-auto flex min-h-full max-w-[940px] flex-col justify-center px-8 py-10">
        <header className="flex items-start gap-4">
          <Logo size={52} />
          <div className="min-w-0 flex-1">
            <h1 className="font-bold text-[30px] leading-tight tracking-[-0.015em]">{t("title")}</h1>
            <p className="mt-1.5 max-w-[58ch] text-pretty text-base text-muted">{t("intro")}</p>
          </div>
          <LanguagePicker label={t("settings:language.label")} className="w-56 shrink-0" />
        </header>

        <section className="mt-9">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-semibold text-lg">{t("look")}</h2>
              <p className="text-muted">{t("lookHelp")}</p>
            </div>
            <ThemePicker />
          </div>
          <ModePicker />
        </section>

        <section className="mt-9">
          <h2 className="font-semibold text-lg">{t("start")}</h2>
          <div className="mt-3 grid grid-cols-3 gap-4 max-[900px]:gap-2.5">
            {starts
              .filter(({ id }) => hasCommand(id))
              .map(({ id, key, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => void runCommand(id)}
                  className="flex items-start gap-3.5 rounded-panel border border-line bg-raised p-4 text-left transition-colors hover:border-accent-text hover:bg-hover"
                >
                  <Icon className="mt-0.5 size-5 shrink-0 text-accent-text" aria-hidden />
                  <span>
                    <span className="block font-semibold">{t(`${key}.title`)}</span>
                    <span className="mt-0.5 block text-pretty text-muted text-sm">{t(`${key}.help`)}</span>
                  </span>
                </button>
              ))}
          </div>
          <div className="mt-5 flex justify-end">
            <Button variant={hasRepositories ? "primary" : "ghost"} onClick={finish}>
              {hasRepositories ? t("continue") : t("skip")}
            </Button>
          </div>
        </section>
      </div>
    </main>
  );
}
