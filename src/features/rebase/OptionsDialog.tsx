import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import { Banner, Button, Dialog, useDialogHandle } from "@/components";
import { OptionsForm } from "./OptionsForm";

/** These decide which steps git proposes. The others only change how they run. */
const planning = ["autosquash", "rebaseMerges", "updateRefs", "reapplyCherryPicks", "forkPoint"] as const;
export const changesPlan = (a: RebaseOptions, b: RebaseOptions) =>
  planning.some((name) => (a[name] ?? false) !== (b[name] ?? false));

export function OptionsDialog({ options, isEdited }: { options: RebaseOptions; isEdited: boolean }) {
  const { t } = useTranslation("rebase");
  const { open, close } = useDialogHandle<RebaseOptions>();
  const [value, setValue] = useState(options);
  const isNewPlan = changesPlan(options, value);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("options.title")}
      onSubmit={() => close(value)}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t(isNewPlan && isEdited ? "options.restart" : "options.apply")}
          </Button>
        </>
      }
    >
      <OptionsForm value={value} onChange={setValue} isPlan />
      {isNewPlan && isEdited && (
        <Banner tone="warning" className="mt-4 rounded-control" title={t("options.loses")} />
      )}
    </Dialog>
  );
}
