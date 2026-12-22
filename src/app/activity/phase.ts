import i18n from "i18next";
import type { Operation } from "@/stores/operations";

/** The step git is at, in the current language: "Receiving objects" is "shell:phase.receivingObjects". */
export function phaseLabel({ phase }: Pick<Operation, "phase">): string | null {
  if (phase === null) return null;
  const [first = "", ...rest] = phase.toLowerCase().split(/[^a-z]+/);
  const key = `shell:phase.${first}${rest.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("")}`;
  return i18n.exists(key) ? i18n.t(key) : phase;
}
