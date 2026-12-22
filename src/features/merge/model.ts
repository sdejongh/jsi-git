/** From what the dialog shows to what git gets. Pure, so it can be tested. */
import type { MergeOptions } from "@/bindings/MergeOptions";
import type { MergePreview } from "@/bindings/MergePreview";
import type { StrategyOptions } from "@/bindings/StrategyOptions";
import { formatCommand } from "@/components";

export type How = "auto" | "commit" | "forwardOnly" | "squash";

export interface MergeForm {
  how: How;
  /** Null as long as the proposed one was not changed. */
  message: string | null;
  strategy: StrategyOptions;
  stopsBeforeCommit: boolean;
  autostash: boolean;
  signoff: boolean;
  signs: boolean;
  verifySignatures: boolean;
  skipHooks: boolean;
  allowsUnrelated: boolean;
}

export const initialForm: MergeForm = {
  how: "auto",
  message: null,
  strategy: {},
  stopsBeforeCommit: false,
  autostash: false,
  signoff: false,
  signs: false,
  verifySignatures: false,
  skipHooks: false,
  allowsUnrelated: false,
};

export function toOptions(form: MergeForm): MergeOptions {
  const { how, message, strategy } = form;
  const isSquash = how === "squash";
  return {
    // Always given, so that the configuration cannot do something else than what is shown.
    fastForward: how === "commit" ? "never" : how === "forwardOnly" ? "only" : "allow",
    ...(isSquash && { squash: true }),
    ...(!isSquash && message !== null && { message }),
    ...(!isSquash && form.stopsBeforeCommit && { noCommit: true }),
    ...(Object.keys(strategy).length > 0 && { strategy }),
    ...(form.autostash && { autostash: true }),
    ...(form.signoff && !isSquash && { signoff: true }),
    ...(form.signs && !isSquash && { signing: { type: "always" as const } }),
    ...(form.verifySignatures && { verifySignatures: true }),
    ...(form.skipHooks && { noVerify: true }),
    ...(form.allowsUnrelated && { allowUnrelatedHistories: true }),
  };
}

const whitespace = {
  carriageReturnAtLineEnd: "ignore-cr-at-eol",
  atLineEnd: "ignore-space-at-eol",
  amount: "ignore-space-change",
  all: "ignore-all-space",
};

function strategyArgs(options: StrategyOptions): string[] {
  const { strategy, favor, ignoreWhitespace, renormalize, renameThreshold, diffAlgorithm, subtree } = options;
  const extra = [
    favor,
    ignoreWhitespace && whitespace[ignoreWhitespace],
    renormalize && "renormalize",
    renameThreshold !== undefined && `find-renames=${renameThreshold}%`,
    diffAlgorithm && `diff-algorithm=${diffAlgorithm}`,
    subtree && `subtree=${subtree}`,
  ].filter((option): option is string => typeof option === "string" && option !== "");
  return [...(strategy ? [`--strategy=${strategy}`] : []), ...extra.map((it) => `--strategy-option=${it}`)];
}

export function mergeCommand(names: readonly string[], options: MergeOptions): string {
  return formatCommand(
    "merge",
    options.squash && "--squash",
    options.fastForward === "never" && "--no-ff",
    options.fastForward === "only" && "--ff-only",
    options.noCommit && "--no-commit",
    options.autostash && "--autostash",
    options.signoff && "--signoff",
    options.signing?.type === "always" && "--gpg-sign",
    options.verifySignatures && "--verify-signatures",
    options.noVerify && "--no-verify",
    options.allowUnrelatedHistories && "--allow-unrelated-histories",
    ...strategyArgs(options.strategy ?? {}),
    options.message !== undefined && `--message=${options.message.trim().split("\n")[0]}`,
    ...names,
  );
}

export type Outcome =
  | "upToDate"
  | "fastForward"
  | "commit"
  | "conflicts"
  | "squash"
  | "squashConflicts"
  | "prepared"
  /** What was asked is impossible. */
  | "notForward"
  | "unrelated"
  | "severalConflicts";

const impossible: readonly Outcome[] = ["upToDate", "notForward", "unrelated", "severalConflicts"];
export const canMerge = (outcome: Outcome) => !impossible.includes(outcome);

/** What the merge would end with, given the choices made. */
export function expect(preview: MergePreview, form: MergeForm, count: number): Outcome {
  const { relation, conflicts } = preview;
  if (relation === "upToDate") return "upToDate";
  if (relation === "unrelated" && !form.allowsUnrelated) return "unrelated";
  const isForward = relation === "fastForward";
  if (form.how === "forwardOnly") return isForward ? "fastForward" : "notForward";
  if (conflicts.length > 0) {
    if (count > 1) return "severalConflicts";
    return form.how === "squash" ? "squashConflicts" : "conflicts";
  }
  if (form.how === "squash") return "squash";
  if (isForward && form.how === "auto") return "fastForward";
  return form.stopsBeforeCommit ? "prepared" : "commit";
}
