import type { BisectStartOptions } from "@/bindings/BisectStartOptions";
import type { BisectState } from "@/bindings/BisectState";
import type { BisectTerms } from "@/bindings/BisectTerms";
import type { BisectVerdict } from "@/bindings/BisectVerdict";

export const defaultTerms: BisectTerms = { bad: "bad", good: "good" };

export const hasCustomTerms = ({ bad, good }: BisectTerms) =>
  bad !== defaultTerms.bad || good !== defaultTerms.good;

/** The subcommand of git that gives a verdict. */
export const verdictWord = (verdict: BisectVerdict, terms: BisectTerms) =>
  verdict === "skip" ? "skip" : terms[verdict];

export type Phase = "waiting" | "testing" | "found" | "inconclusive";

/** Where a search stands. It waits until a broken and a working commit are both known. */
export function phaseOf(state: BisectState): Phase {
  if (state.outcome) return state.outcome.type;
  return state.bad !== null && state.good.length > 0 ? "testing" : "waiting";
}

/** What would be forgotten by stopping: the answers, not the two ends the user can give again. */
export const answersOf = (state: BisectState) => [
  ...state.good.slice(1).map((oid) => ({ oid, verdict: "good" as const })),
  ...state.skipped.map((oid) => ({ oid, verdict: "skip" as const })),
];

export interface StartForm {
  bad: string;
  good: string | null;
  badTerm: string;
  goodTerm: string;
  paths: string;
  firstParent: boolean;
  noCheckout: boolean;
  /** Uncommitted changes are stashed for the search and brought back at its end. */
  setAside: boolean;
}

export const emptyForm: StartForm = {
  bad: "HEAD",
  good: null,
  badTerm: "",
  goodTerm: "",
  paths: "",
  firstParent: false,
  noCheckout: false,
  setAside: true,
};

export const pathsOf = (text: string) => text.split("\n").filter((line) => line.trim() !== "");

/** Git takes both words or none, each made of letters, digits, "-" and "_". */
export function termsError({ badTerm, goodTerm }: StartForm): "both" | "characters" | "same" | null {
  if (!badTerm && !goodTerm) return null;
  if (!badTerm || !goodTerm) return "both";
  if (![badTerm, goodTerm].every((term) => /^[\p{L}\p{N}_-]+$/u.test(term))) return "characters";
  return badTerm === goodTerm ? "same" : null;
}

export function startOptions(form: StartForm): BisectStartOptions {
  return {
    bad: form.bad || undefined,
    good: form.good ? [form.good] : [],
    badTerm: form.badTerm || undefined,
    goodTerm: form.goodTerm || undefined,
    paths: pathsOf(form.paths),
    firstParent: form.firstParent,
    noCheckout: form.noCheckout,
    setAside: form.setAside,
  };
}
