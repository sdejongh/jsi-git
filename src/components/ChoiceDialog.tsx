import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./Button";
import { cn } from "./cn";
import { Dialog } from "./Dialog";
import { openDialog, useDialogHandle } from "./overlays";

export interface Choice<T extends string> {
  value: T;
  /** Says what will happen, such as "Put them in a stash". */
  label: string;
  help: string;
  /** Loses something. */
  danger?: boolean;
}

export interface ChoiceOptions<T extends string> {
  title: string;
  description: string;
  /** The best one first. */
  choices: readonly Choice<T>[];
  /** What the question is about, such as a list of files. */
  children?: ReactNode;
}

/** Asks which way to go on when there are several. Undefined when the user gives up. */
export function chooseAction<T extends string>(options: ChoiceOptions<T>): Promise<T | undefined> {
  return openDialog<T>(<ChoiceDialog {...options} />);
}

function ChoiceDialog<T extends string>({ title, description, choices, children }: ChoiceOptions<T>) {
  const { t } = useTranslation("components");
  const { open, close } = useDialogHandle<T>();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={title}
      description={description}
      footer={<Button onClick={() => close()}>{t("cancel")}</Button>}
    >
      <ul className="flex flex-col gap-2 compact:gap-1.5">
        {choices.map(({ value, label, help, danger }) => (
          <li key={value}>
            <button
              type="button"
              onClick={() => close(value)}
              className="group flex w-full items-center gap-3 rounded-control border border-line bg-raised px-3.5 py-2.5 text-left hover:border-line-control hover:bg-hover compact:py-1.5"
            >
              <span className="min-w-0 flex-1">
                <span className={cn("block font-medium", danger && "text-danger")}>{label}</span>
                <span className="block text-pretty text-muted text-sm">{help}</span>
              </span>
              <ChevronRight className="size-icon shrink-0 text-subtle group-hover:text-fg" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {children && <div className="mt-4">{children}</div>}
    </Dialog>
  );
}

/** Paths in a box that scrolls, for the question above them. */
export function PathList({ title, paths }: { title: string; paths: readonly string[] }) {
  if (paths.length === 0) return null;
  return (
    <section className="mt-3 rounded-control border border-line bg-sunken first:mt-0">
      <h3 className="px-3 pt-2 pb-1 font-medium text-muted text-sm">{title}</h3>
      <ul className="max-h-36 overflow-auto px-3 pb-2">
        {paths.map((path) => (
          <li key={path} className="select-text break-all font-mono text-sm">
            {path}
          </li>
        ))}
      </ul>
    </section>
  );
}
