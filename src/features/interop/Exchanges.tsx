import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Output } from "@/components";
import { confirmPublish, type Exchange, exchange } from "./actions";
import { Section } from "./Section";

export interface ExchangeStep extends Omit<Exchange, "title"> {
  name: string;
  /** For what publishes: the same without sending anything, shown before asking. */
  trial?: Pick<Exchange, "command" | "run">;
}

/** The steps of the work with a server, and what the last one printed. */
export function Exchanges({
  system,
  prefix,
  steps,
  children,
}: {
  system: string;
  /** Of the texts of the steps. */
  prefix: string;
  steps: ExchangeStep[];
  children?: ReactNode;
}) {
  const { t } = useTranslation("interop");
  const [printed, setPrinted] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const start = async ({ name, trial, ...step }: ExchangeStep) => {
    const title = t(`${prefix}.${name}`);
    setRunning(name);
    try {
      if (trial) {
        const preview = await exchange({ ...step, ...trial, undoable: false, title: t("publish.trying") });
        if (preview === undefined) return;
        setPrinted(preview);
        if (!(await confirmPublish(system, preview, step.command))) return;
      }
      const output = await exchange({ ...step, title });
      if (output !== undefined) setPrinted(output);
    } finally {
      setRunning(null);
    }
  };
  return (
    <Section title={t(`${prefix}.workTitle`)} help={t(`${prefix}.workHelp`)}>
      <ul className="flex flex-col gap-2">
        {steps.map((step) => (
          <li key={step.name} className="flex flex-wrap items-center gap-3">
            <Button
              className="w-52 shrink-0 justify-start"
              loading={running === step.name}
              disabled={running !== null}
              onClick={() => void start(step)}
            >
              {t(`${prefix}.${step.name}`)}
            </Button>
            <span className="min-w-0 flex-1 basis-64 text-pretty text-muted text-sm">
              {t(`${prefix}.${step.name}Help`)}
            </span>
          </li>
        ))}
      </ul>
      {children}
      {printed !== null && (
        <div className="mt-4">
          <Output text={printed} label={t("printed")} empty={t("nothingPrinted")} />
        </div>
      )}
    </Section>
  );
}
