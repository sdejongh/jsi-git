import i18n from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Hooks } from "@/bindings/Hooks";
import { Banner, Button, Dialog, DirectoryField, RadioList, toast, useDialogHandle } from "@/components";
import { navigate, runOperation } from "@/extensions";
import { setSetting, unsetSetting, useConfigEntries } from "@/ipc/config";
import type { RepoId } from "@/ipc/types";

const key = "core.hooksPath";

/** Writes the folder of the hooks for this repository, or goes back to the usual one with null. */
async function setHooksPath(repoId: RepoId, path: string | null, before: string | null): Promise<boolean> {
  const isDone = await runOperation({
    repoId,
    title: i18n.t("hooks:changing"),
    run: async () => {
      if (path === null) await unsetSetting(repoId, { type: "local" }, key, true);
      else await setSetting(repoId, { type: "local" }, key, path);
      return true;
    },
    refresh: ["config"],
  });
  if (!isDone) return false;
  toast({
    tone: "success",
    title: i18n.t(path === null ? "hooks:path.usualDone" : "hooks:path.done", { path }),
    onUndo: () => void setHooksPath(repoId, before, path),
  });
  return true;
}

/** Where git looks for hooks. */
export function PathDialog({ repoId, hooks }: { repoId: RepoId; hooks: Hooks }) {
  const { t } = useTranslation("hooks");
  const { open, close } = useDialogHandle();
  const entries = useConfigEntries(repoId).data;
  const found = entries?.filter((entry) => entry.key === "core.hookspath") ?? [];
  const local = found.findLast(({ scope }) => scope === "local")?.value ?? null;
  const other = found.findLast(({ scope }) => scope !== "local");
  const [where, setWhere] = useState<"usual" | "folder">(hooks.configuredPath === null ? "usual" : "folder");
  const [path, setPath] = useState(hooks.configuredPath ?? ".githooks");
  const [isChecked, setChecked] = useState(false);
  const folder = path.trim();
  const next = where === "usual" ? null : folder;
  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => !isOpen && close()}
      title={t("path.title")}
      description={<span className="break-all">{t("path.now", { path: hooks.directory })}</span>}
      onSubmit={async () => {
        setChecked(true);
        if (next === "" || !entries) return;
        if (next === local || (await setHooksPath(repoId, next, local))) close();
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!entries}>
            {t("path.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <RadioList<"usual" | "folder">
          label={t("path.title")}
          value={where}
          onValueChange={setWhere}
          options={[
            {
              value: "usual",
              label: t(other ? "path.inherited" : "path.usual"),
              help: other ? t("path.inheritedHelp", { path: other.value }) : t("path.usualHelp"),
            },
            { value: "folder", label: t("path.folder"), help: t("path.folderHelp") },
          ]}
        />
        {where === "folder" && (
          <>
            <DirectoryField
              label={t("path.field")}
              help={t("path.fieldHelp")}
              value={path}
              onChange={setPath}
            />
            {isChecked && !folder && (
              <p role="alert" className="text-danger text-sm">
                {t("path.required")}
              </p>
            )}
            <Banner tone="warning" className="rounded-control" title={t("path.warning")}>
              {t("path.warningHelp")}
            </Banner>
          </>
        )}
        {other && (
          <Button
            size="sm"
            className="self-start"
            onClick={() => {
              close();
              navigate("config", { tab: "all" }, repoId);
            }}
          >
            {t("path.openConfig")}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
