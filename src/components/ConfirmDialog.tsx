import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./Button";
import { CommandPreview } from "./CommandPreview";
import { Dialog } from "./Dialog";
import { openDialog, useDialogHandle } from "./overlays";
import { Checkbox } from "./Toggle";

export interface ConfirmDestructiveOptions {
  /** A question naming the action and its target, such as "Force push feature/login?". */
  title: string;
  /** What changes, in plain words. */
  description: string;
  /** Exactly what will be lost: commits, files, branches. */
  losses: readonly { key: string; label: ReactNode; detail?: ReactNode }[];
  /** Replaces "These items will be lost" above the list. */
  lossesTitle?: string;
  /** Repeats the action, such as "Force push". Never "OK". */
  confirmLabel: string;
  /** The git command that will run. */
  command?: string;
  /** Text of a checkbox that must be ticked first, for the rare actions that affect other people. */
  acknowledge?: string;
}

/**
 * Asks before an action that Undo cannot reverse. When the action takes a restore point, run it directly
 * and offer Undo in the toast instead (see runOperation).
 */
export async function confirmDestructive(options: ConfirmDestructiveOptions): Promise<boolean> {
  return (await openDialog<boolean>(<ConfirmDialog {...options} />)) ?? false;
}

function ConfirmDialog({
  title,
  description,
  losses,
  lossesTitle,
  confirmLabel,
  command,
  acknowledge,
}: ConfirmDestructiveOptions) {
  const { t } = useTranslation("components");
  const { open, close } = useDialogHandle<boolean>();
  const [acknowledged, setAcknowledged] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close(false)}
      role="alertdialog"
      title={title}
      description={description}
      footer={
        <>
          <Button autoFocus onClick={() => close(false)}>
            {t("cancel")}
          </Button>
          <Button
            variant="danger"
            disabled={Boolean(acknowledge) && !acknowledged}
            onClick={() => close(true)}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {losses.length > 0 && (
        <section className="rounded-control border border-danger/35 bg-removed-soft">
          <h3 className="px-3.5 pt-2.5 pb-1 font-semibold text-removed text-sm">
            {lossesTitle ?? t("willBeLost", { count: losses.length })}
          </h3>
          <ul className="max-h-52 overflow-auto px-3.5 pb-2.5">
            {losses.map(({ key, label, detail }) => (
              <li key={key} className="flex items-baseline gap-3 py-1">
                <span className="min-w-0 flex-1 select-text break-words">{label}</span>
                {detail && <span className="shrink-0 text-muted text-sm">{detail}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {command && <CommandPreview command={command} className="mt-4" />}
      {acknowledge && (
        <Checkbox
          className="mt-4"
          checked={acknowledged}
          onCheckedChange={setAcknowledged}
          label={acknowledge}
        />
      )}
    </Dialog>
  );
}
