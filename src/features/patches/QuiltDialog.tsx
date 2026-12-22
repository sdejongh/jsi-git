import { PackagePlus, SearchCheck } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { QuiltImportOptions } from "@/bindings/QuiltImportOptions";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Field,
  formatCommand,
  Input,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions";
import { importQuilt } from "@/ipc/patch";
import type { RepoId } from "@/ipc/types";
import { everything } from "@/sequencer/run";
import { explainVersion } from "@/sequencer/version";
import { DirectoryField } from "./DirectoryField";

/** Commits a series of quilt patches, once a dry run went well. */
export function QuiltDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("patches");
  const { open, close } = useDialogHandle();
  const [options, setOptions] = useState<QuiltImportOptions>({});
  /** What the dry run printed, for the current options only. */
  const [report, setReport] = useState<string | null>(null);
  const set = (values: QuiltImportOptions) => {
    setOptions({ ...options, ...values });
    setReport(null);
  };
  const command = (dryRun: boolean) =>
    formatCommand(
      "quiltimport",
      dryRun && "--dry-run",
      options.keepNonPatch && "--keep-non-patch",
      options.author && `--author=${options.author}`,
      "--patches",
      options.patches || "…",
    );
  const run = (dryRun: boolean) =>
    runOperation({
      repoId,
      title: t(dryRun ? "quilt.checking" : "quilt.running"),
      command: command(dryRun),
      run: (opId) => importQuilt(repoId, { ...options, dryRun }, opId),
      success: dryRun ? undefined : t("quilt.done"),
      undoable: !dryRun,
      untilPushed: true,
      refresh: dryRun ? [] : everything,
      onError: explainVersion,
    });
  const next = async () => {
    if (!options.patches) return;
    if (report === null) {
      const printed = await run(true);
      if (printed !== undefined) setReport(printed);
    } else if ((await run(false)) !== undefined) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => !isOpen && close()}
      title={t("quilt.title")}
      description={t("quilt.help")}
      onSubmit={() => void next()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button
            type="submit"
            variant="primary"
            icon={report === null ? SearchCheck : PackagePlus}
            disabled={!options.patches}
          >
            {t(report === null ? "quilt.check" : "quilt.confirm")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <DirectoryField
          label={t("quilt.directory")}
          value={options.patches ?? ""}
          onChange={(patches) => set({ patches })}
        />
        <Field label={t("quilt.author")} help={t("quilt.authorHelp")} optional>
          <Input
            value={options.author ?? ""}
            onChange={(event) => set({ author: event.target.value || undefined })}
          />
        </Field>
        <Checkbox
          checked={options.keepNonPatch ?? false}
          onCheckedChange={(keepNonPatch) => set({ keepNonPatch })}
          label={t("quilt.keepNonPatch")}
        />
        {report !== null && (
          <pre className="max-h-48 select-text overflow-auto rounded-control bg-sunken p-2 font-mono text-xs">
            {report || t("quilt.ready")}
          </pre>
        )}
        <CommandPreview command={command(report === null)} />
      </div>
    </Dialog>
  );
}
