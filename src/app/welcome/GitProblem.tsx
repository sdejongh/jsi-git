import { Download, RotateCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { CommandPreview } from "@/components/CommandPreview";
import { Field } from "@/components/Field";
import { Input } from "@/components/Input";
import { guard } from "@/extensions/actions";
import { detectGit, openUrl, useAppInfo } from "@/ipc/app";
import type { AppError } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { Logo } from "../Logo";
import { LanguagePicker } from "../settings/panels";

const downloads = {
  windows: "https://git-scm.com/download/win",
  linux: "https://git-scm.com/download/linux",
  macos: "https://git-scm.com/download/mac",
};

const linuxCommands = [
  ["Fedora, RHEL", "sudo dnf install git"],
  ["Debian, Ubuntu, Mint", "sudo apt install git"],
  ["Arch, Manjaro", "sudo pacman -S git"],
  ["openSUSE", "sudo zypper install git"],
] as const;

/** Shown instead of the application when git is absent, too old, or does not start. */
export function GitProblem({ error }: { error: AppError }) {
  const { t } = useTranslation("welcome");
  const platform = useAppInfo().data?.platform ?? "linux";
  const { tools, update } = useSettings();
  const [path, setPath] = useState(tools.gitPath ?? "");
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const isOld = error.kind === "gitTooOld";
  const check = () =>
    guard(null, async () => {
      setChecking(true);
      try {
        const gitPath = path.trim() || null;
        if (gitPath !== tools.gitPath) await update({ tools: { gitPath } });
        await detectGit();
        setChecked(true);
      } finally {
        setChecking(false);
      }
    });
  const url = downloads[platform as keyof typeof downloads] ?? "https://git-scm.com/downloads";
  return (
    <main className="h-full overflow-y-auto bg-canvas">
      <div className="mx-auto flex min-h-full max-w-[720px] flex-col justify-center px-8 py-10">
        <header className="flex items-start gap-4">
          <Logo size={44} />
          <div className="min-w-0 flex-1">
            <h1 className="text-balance font-bold text-2xl leading-tight tracking-[-0.01em]">
              {isOld
                ? t("git.oldTitle")
                : error.kind === "gitNotFound"
                  ? t("git.title")
                  : t("git.brokenTitle")}
            </h1>
            <p className="mt-1.5 text-pretty text-base text-muted">
              {isOld ? t("git.oldHelp") : t("git.help")}
            </p>
          </div>
          <LanguagePicker label={t("settings:language.label")} className="w-56 shrink-0" />
        </header>

        <section className="mt-7 rounded-panel border border-line bg-raised p-5">
          <h2 className="font-semibold text-lg">{t(isOld ? "git.updateIt" : "git.installIt")}</h2>
          {platform === "linux" ? (
            <>
              <p className="mt-1 text-pretty text-muted">{t("git.linux")}</p>
              <dl className="mt-4 grid grid-cols-[auto_1fr] items-center gap-x-5 gap-y-2.5">
                {linuxCommands.map(([system, command]) => (
                  <div key={system} className="contents">
                    <dt>{system}</dt>
                    <dd className="min-w-0">
                      <CommandPreview command={command} />
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <p className="mt-1 text-pretty text-muted">
              {platform === "windows" ? t("git.windows") : t("git.macos")}
            </p>
          )}
          <Button icon={Download} className="mt-4" onClick={() => void guard(null, () => openUrl(url))}>
            {t("git.download")}
          </Button>
        </section>

        <section className="mt-5">
          <Field
            label={t("git.path")}
            help={t("git.pathHelp")}
            error={checked && !checking ? t("git.stillMissing") : undefined}
          >
            <div className="flex gap-2">
              <Input
                mono
                value={path}
                placeholder={platform === "windows" ? "C:\\Program Files\\Git\\cmd\\git.exe" : "/usr/bin/git"}
                onChange={(event) => {
                  setPath(event.target.value);
                  setChecked(false);
                }}
              />
              <Button variant="primary" icon={RotateCw} loading={checking} onClick={() => void check()}>
                {t("git.check")}
              </Button>
            </div>
          </Field>
          <code className="mt-4 block select-text whitespace-pre-wrap text-sm text-subtle">
            {error.message}
          </code>
        </section>
      </div>
    </main>
  );
}
