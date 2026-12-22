import type { CommitOptions } from "@/bindings/CommitOptions";
import type { FixupKind } from "@/bindings/FixupKind";
import type { MessageTemplate } from "@/bindings/MessageTemplate";
import type { Mode } from "@/stores/settings";
import { hasComments, isSameMessage, joinMessage, toCommitDate } from "./message";
import type { Draft } from "./store";

/** Everything that decides what the button does. */
export interface Situation {
  mode: Mode;
  staged: number;
  /** Changed files that are not staged, conflicts left out. */
  others: number;
  conflicts: number;
  /** The operation in progress, as git-core names it. */
  operation: string | null;
  /** Several commits are being applied: a commit does not end the operation. */
  isSeries: boolean;
  hasHead: boolean;
  /** Null until it is known. */
  hasIdentity: boolean | null;
  whenNothingStaged: "commitAll" | "wait";
}

export type Action =
  "commit" | "commitAll" | "empty" | "amend" | "amendMessage" | "correct" | "finish" | "wait";

/** What prevents from committing, the most important first. */
export type Obstacle = "conflicts" | "identity" | "nothing" | "summary";

export interface Plan {
  action: Action;
  obstacle: Obstacle | null;
  /** Files that will be in the commit. */
  count: number;
  /** Everything has to be staged first. */
  stagesAll: boolean;
  /** Such as a rebase, that goes on with its own button. */
  isAside: boolean;
}

/** Operations that end with one commit. */
const endsWithCommit = (operation: string | null, isSeries: boolean) =>
  operation === "merge" || ((operation === "cherryPick" || operation === "revert") && !isSeries);

export function makePlan(draft: Draft, situation: Situation): Plan {
  const { mode, staged, others, conflicts, operation, isSeries, hasHead, hasIdentity } = situation;
  const { aim } = draft;
  const finishes = endsWithCommit(operation, isSeries) && aim.type === "new";
  const isAside = operation !== null && operation !== "bisect" && !endsWithCommit(operation, isSeries);

  let action: Action;
  let stagesAll = false;
  if (finishes) action = "finish";
  else if (aim.type === "amend" && hasHead) action = staged > 0 ? "amend" : "amendMessage";
  else if (aim.type === "older") action = "correct";
  else if (staged > 0) action = "commit";
  else if (draft.allowEmpty) action = "empty";
  else if (others > 0 && !isAside && (mode === "guided" || situation.whenNothingStaged === "commitAll")) {
    action = "commitAll";
    stagesAll = true;
  } else action = "wait";

  // A correction without anything staged takes everything too, unless it is about the message.
  if (action === "correct" && staged === 0 && aim.type === "older" && aim.how !== "rewrite" && others > 0) {
    stagesAll = true;
  }

  const needsSummary = !(aim.type === "older" && aim.how !== "rewrite");
  const isUnchanged =
    aim.type === "new" && draft.proposed?.from === "template" && isSameMessage(draft, draft.proposed);
  let obstacle: Obstacle | null = null;
  if (conflicts > 0) obstacle = "conflicts";
  else if (hasIdentity === false) obstacle = "identity";
  else if (action === "wait" || (action === "correct" && needsFiles(aim) && staged + others === 0)) {
    obstacle = "nothing";
  } else if (needsSummary && (draft.summary.trim() === "" || isUnchanged)) obstacle = "summary";
  return { action, obstacle, count: stagesAll ? others : staged, stagesAll, isAside };
}

const needsFiles = (aim: Draft["aim"]) => aim.type === "older" && aim.how !== "rewrite";

/** Fields that only make sense when they are complete. */
export const isTrailerKey = (key: string) => /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(key);

/** What the backend is asked. Options that keep their default are left out. */
export function toOptions(
  draft: Draft,
  plan: Pick<Plan, "action">,
  context: { signoff: boolean; template: MessageTemplate | null },
): CommitOptions {
  const { aim, author, trailers, coAuthors, signing } = draft;
  const options: CommitOptions = {};
  const message = joinMessage(draft);
  const isOlder = aim.type === "older";
  if (message !== "" && !(isOlder && aim.how !== "squash")) options.message = message;
  const isTemplate = aim.type === "new" && draft.proposed?.from === "template";
  if (isTemplate && context.template && hasComments(message, context.template.commentPrefix)) {
    options.cleanup = "comments";
  }
  if (aim.type === "amend") options.amend = true;
  if (aim.type === "amend" && draft.resetAuthor) options.resetAuthor = true;
  else if (author) options.author = author;
  if (draft.signoff ?? context.signoff) options.signoff = true;
  if (coAuthors.length > 0) options.coAuthors = coAuthors;
  const complete = trailers.filter(({ key, value }) => isTrailerKey(key) && value.trim() !== "");
  if (complete.length > 0) options.trailers = complete;
  if (signing.type !== "default") options.signing = signing;
  const authorDate = toCommitDate(draft.authorDate);
  if (authorDate) options.authorDate = authorDate;
  const committerDate = toCommitDate(draft.committerDate);
  if (committerDate) options.committerDate = committerDate;
  // Changing only the message, or ending a merge that brings nothing, is not a mistake.
  if (draft.allowEmpty || plan.action === "amendMessage" || plan.action === "finish")
    options.allowEmpty = true;
  if (draft.noVerify) options.noVerify = true;
  return options;
}

export function toFixupKind(draft: Draft, plan: Pick<Plan, "count">): FixupKind {
  const { aim } = draft;
  const how = aim.type === "older" ? aim.how : "fixup";
  if (how !== "rewrite") return { type: how };
  return { type: plan.count > 0 ? "amend" : "reword", message: joinMessage(draft) };
}

/** Options that are on although they are out of sight, to show in the form. */
export type ActiveOption =
  "signoff" | "signed" | "unsigned" | "author" | "date" | "resetAuthor" | "trailers" | "empty" | "noVerify";

export function activeOptions(draft: Draft, signoff: boolean): ActiveOption[] {
  const options: [ActiveOption, boolean][] = [
    ["signoff", draft.signoff ?? signoff],
    ["signed", draft.signing.type === "always"],
    ["unsigned", draft.signing.type === "never"],
    ["author", draft.author !== null],
    ["resetAuthor", draft.resetAuthor && draft.aim.type === "amend"],
    ["date", draft.authorDate !== "" || draft.committerDate !== ""],
    ["trailers", draft.trailers.some(({ key, value }) => key !== "" && value !== "")],
    ["empty", draft.allowEmpty],
    ["noVerify", draft.noVerify],
  ];
  return options.filter(([, isOn]) => isOn).map(([option]) => option);
}

/** The values that turn an option off. */
export const withoutOption: Record<ActiveOption, Partial<Draft>> = {
  signoff: { signoff: false },
  signed: { signing: { type: "default" } },
  unsigned: { signing: { type: "default" } },
  author: { author: null },
  resetAuthor: { resetAuthor: false },
  date: { authorDate: "", committerDate: "" },
  trailers: { trailers: [] },
  empty: { allowEmpty: false },
  noVerify: { noVerify: false },
};
