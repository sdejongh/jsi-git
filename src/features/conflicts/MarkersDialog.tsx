import { useTranslation } from "react-i18next";
import { Button, Dialog, useDialogHandle } from "@/components";

export interface MarkersDialogProps {
  /** Name of the file. */
  name: string;
  /** Lines that look like markers, from 1. Empty if they are not known. */
  lines: readonly number[];
}

const shown = 8;

/** Stops before accepting a file that still contains conflict markers. Resolves with true to go on. */
export function MarkersDialog({ name, lines }: MarkersDialogProps) {
  const { t, i18n } = useTranslation("conflicts");
  const { open, close } = useDialogHandle<boolean>();
  const list = new Intl.ListFormat(i18n.language).format(lines.slice(0, shown).map(String));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close(false)}
      role="alertdialog"
      title={t("markers.title", { name })}
      description={t("markers.help")}
      footer={
        <>
          <Button onClick={() => close(true)}>{t("markers.accept")}</Button>
          <Button variant="primary" autoFocus onClick={() => close(false)}>
            {t("markers.fix")}
          </Button>
        </>
      }
    >
      <div className="rounded-control border border-line bg-sunken px-3.5 py-2.5">
        <code className="block text-conflict">{"<<<<<<<  =======  >>>>>>>"}</code>
        {lines.length > 0 && (
          <p className="mt-1.5 text-sm">
            {lines.length > shown
              ? t("markers.linesAndMore", { lines: list, count: lines.length - shown })
              : t("markers.lines", { lines: list, count: lines.length })}
          </p>
        )}
      </div>
    </Dialog>
  );
}
