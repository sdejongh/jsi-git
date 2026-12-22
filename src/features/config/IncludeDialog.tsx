import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConfigScope } from "@/bindings/ConfigScope";
import { Button, Dialog, Field, Input, RadioList, useDialogHandle } from "@/components";
import { runOperation } from "@/extensions";
import { addInclude, refreshConfig } from "@/ipc/config";
import type { RepoId } from "@/ipc/types";
import { ScopeChoice } from "./SettingDialog";

type When = "always" | "gitdir" | "onbranch";

/** Reads the settings of another file, always or only for some repositories. */
export function IncludeDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("config");
  const { open, close } = useDialogHandle();
  const [path, setPath] = useState("");
  const [when, setWhen] = useState<When>("always");
  const [pattern, setPattern] = useState("");
  const [scope, setScope] = useState<ConfigScope>("global");
  const [isChecked, setChecked] = useState(false);
  const file = path.trim();
  const rule = pattern.trim();
  const save = async () => {
    setChecked(true);
    if (!file || (when !== "always" && !rule)) return;
    const condition = when === "always" ? null : `${when}:${rule}`;
    const isDone = await runOperation({
      repoId,
      title: t("saving"),
      run: async () => {
        await addInclude(repoId, { type: scope }, condition, file);
        return true;
      },
      success: t("include.done"),
      refresh: ["config"],
    });
    await refreshConfig();
    if (isDone) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("include.title")}
      description={t("include.help")}
      onSubmit={() => void save()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("include.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("include.file")} error={isChecked && !file && t("required")}>
          <Input
            mono
            value={path}
            placeholder="~/.gitconfig-work"
            onChange={(event) => setPath(event.target.value)}
          />
        </Field>
        <RadioList<When>
          label={t("include.when")}
          value={when}
          onValueChange={setWhen}
          options={(["always", "gitdir", "onbranch"] as const).map((value) => ({
            value,
            label: t(`include.${value}`),
            help: t(`include.${value}Help`),
          }))}
        />
        {when !== "always" && (
          <Field label={t(`include.${when}Pattern`)} error={isChecked && !rule && t("required")}>
            <Input
              mono
              value={pattern}
              placeholder={when === "gitdir" ? "~/work/" : "release/**"}
              onChange={(event) => setPattern(event.target.value)}
            />
          </Field>
        )}
        <ScopeChoice value={scope} onChange={setScope} />
      </div>
    </Dialog>
  );
}
