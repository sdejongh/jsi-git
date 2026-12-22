import i18n from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RepoPath } from "@/bindings/RepoPath";
import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  displayPath,
  Explain,
  Field,
  Input,
  Segmented,
  Select,
  toast,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions";
import { addIgnoreRule, removeFiles } from "@/ipc/file";
import type { RepoId } from "@/ipc/types";
import {
  extensionOf,
  folderOf,
  type IgnorePlace,
  type IgnoreScope,
  ignoreFileFor,
  ignoreFolder,
  patternFor,
} from "./ignore";

/** Writes an ignore rule: for what, and in which file. */
export function IgnoreDialog({
  repoId,
  path,
  isTracked,
}: {
  repoId: RepoId;
  path: RepoPath;
  isTracked: boolean;
}) {
  const { t } = useTranslation("changes");
  const { open, close } = useDialogHandle();
  const isFolder = path.endsWith("/");
  const extension = extensionOf(path);
  const folder = folderOf(path);
  const [scope, setScope] = useState<IgnoreScope>(isFolder ? "folder" : "file");
  const [place, setPlace] = useState<IgnorePlace>("shared");
  const [own, setOwn] = useState<string | null>(null);
  const [untracks, setUntracks] = useState(true);
  const [busy, setBusy] = useState(false);
  const pattern = own ?? patternFor(path, scope, place);
  const isValid = pattern.trim() !== "" && !/[\r\n]/.test(pattern);
  const parent = ignoreFolder(path);

  const submit = async () => {
    if (!isValid || busy) return;
    setBusy(true);
    const added = await runOperation({
      repoId,
      title: i18n.t("changes:run.ignoring", { pattern }),
      run: async () => {
        const isNew = await addIgnoreRule(repoId, ignoreFileFor(path, place), pattern);
        if (isTracked && untracks) {
          await removeFiles(repoId, [path], { keepFiles: true, recursive: true, force: true });
        }
        return isNew ? "new" : "known";
      },
      refresh: ["status"],
    });
    setBusy(false);
    if (!added) return;
    toast({
      title: i18n.t(added === "new" ? "changes:run.ignored" : "changes:run.alreadyIgnored", { pattern }),
      tone: added === "new" ? "success" : "info",
    });
    close();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("ignore.title")}
      description={displayPath(path)}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!isValid} loading={busy}>
            {t("ignore.action")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Explain>{t("ignore.guidance")}</Explain>
        {!isFolder && (
          <Segmented<IgnoreScope>
            className="self-start"
            label={t("ignore.what")}
            value={scope}
            onValueChange={(next) => {
              setScope(next);
              setOwn(null);
            }}
            options={[
              { value: "file", label: t("ignore.file") },
              ...(extension
                ? [{ value: "extension" as const, label: t("ignore.extension", { extension }) }]
                : []),
              ...(folder ? [{ value: "folder" as const, label: t("ignore.folder") }] : []),
            ]}
          />
        )}
        <Field label={t("ignore.where")} help={t(`ignore.places.${place}Help`)}>
          <Select<IgnorePlace>
            value={place}
            onValueChange={(next) => {
              setPlace(next);
              setOwn(null);
            }}
            options={[
              { value: "shared", label: t("ignore.places.shared") },
              ...(parent
                ? [
                    {
                      value: "folder" as const,
                      label: t("ignore.places.folder", { folder: displayPath(parent) }),
                    },
                  ]
                : []),
              { value: "exclude", label: t("ignore.places.exclude") },
              { value: "global", label: t("ignore.places.global") },
            ]}
          />
        </Field>
        <Field label={t("ignore.rule")} help={t("ignore.ruleHelp")}>
          <Input mono value={pattern} onChange={(event) => setOwn(event.target.value)} />
        </Field>
        {isTracked && (
          <div className="rounded-control border border-line bg-canvas p-3">
            <Checkbox
              checked={untracks}
              onCheckedChange={setUntracks}
              label={t("ignore.untrack")}
              help={t("ignore.untrackHelp")}
            />
          </div>
        )}
        {isTracked && !untracks && (
          <Banner tone="warning" title={t("ignore.noEffect")} className="rounded-control px-3" />
        )}
      </div>
    </Dialog>
  );
}
