import type { Operation } from "@/bindings/Operation";
import type { RebaseState } from "@/bindings/RebaseState";

/**
 * Names the two sides of a conflict after what they are.
 *
 * Git calls "ours" the commit HEAD is at, and "theirs" the one being applied. In a merge, ours is the branch
 * of the user. In a rebase it is the opposite: ours is the branch the user builds upon, and theirs is one
 * of his own commits. So the interface never shows these words, only the names found here.
 */
export type Side = "ours" | "theirs";
export const sides: readonly Side[] = ["ours", "theirs"];
export const otherSide = (side: Side): Side => (side === "ours" ? "theirs" : "ours");

/** What waits for the user. The last two have no operation: git only left files in conflict. */
export type Situation = "merge" | "rebase" | "cherryPick" | "revert" | "am" | "stash" | "loose";

export type SideName =
  | { type: "branch"; name: string }
  | { type: "commit"; oid: string; subject: string | null }
  /** The files as they were before a commit, which is what a revert goes back to. */
  | { type: "beforeCommit"; oid: string; subject: string | null }
  | { type: "patch"; step: number | null }
  | { type: "stash" }
  | { type: "localChanges" }
  | { type: "current" }
  | { type: "other" };

/** One sentence saying what the side corresponds to: `conflicts:role.<role>`. */
export type SideRole =
  | "mergeOurs"
  | "mergeTheirs"
  | "rebaseOnto"
  | "rebaseOntoReplayed"
  | "rebaseCommit"
  | "pickOurs"
  | "pickTheirs"
  | "revertOurs"
  | "revertTheirs"
  | "amOurs"
  | "amTheirs"
  | "stashOurs"
  | "stashTheirs"
  | "looseOurs"
  | "looseTheirs";

export interface DescribedSide {
  name: SideName;
  role: SideRole;
  /** The branch the role talks about, for a rebase. */
  branch: string | null;
}

export interface OperationInfo {
  situation: Situation;
  operation: Operation | null;
  ours: DescribedSide;
  theirs: DescribedSide;
}

export interface SideContext {
  operation: Operation | null;
  rebase: RebaseState | null;
  /** The branch checked out, or null when HEAD is detached. */
  branch: string | null;
  headOid: string | null;
  branches: readonly { name: string; oid: string; isRemote: boolean }[];
  /** The first line of the message of a commit, if it is known. */
  subjectOf: (oid: string) => string | null;
  /** The names git wrote next to the markers of a file, if one was read. */
  labels: { ours: string; theirs: string } | null;
}

const situations: Partial<Record<Operation["kind"], Situation>> = {
  merge: "merge",
  rebase: "rebase",
  cherryPick: "cherryPick",
  revert: "revert",
  applyMailbox: "am",
};

export function situationOf({ operation, labels }: Pick<SideContext, "operation" | "labels">): Situation {
  const known = operation && situations[operation.kind];
  if (known) return known;
  return labels?.theirs === "Stashed changes" ? "stash" : "loose";
}

/** Labels that say nothing more than "ours" and "theirs". */
const emptyLabels = new Set(["", "HEAD", "ours", "theirs", "Updated upstream", "Stashed changes"]);

function branchAt(context: SideContext, oid: string): string | null {
  const found = context.branches.filter((branch) => branch.oid === oid);
  return (found.find((branch) => !branch.isRemote) ?? found[0])?.name ?? null;
}

export function describeOperation(context: SideContext): OperationInfo {
  const { operation, rebase, labels } = context;
  const situation = situationOf(context);
  const commitName = (oid: string): SideName => ({ type: "commit", oid, subject: context.subjectOf(oid) });
  const current = (): SideName => {
    if (context.branch) return { type: "branch", name: context.branch };
    return context.headOid ? commitName(context.headOid) : { type: "current" };
  };
  /** A branch if one is there, or else the word git used, or else the commit. */
  const nameOf = (oid: string, label?: string): SideName => {
    const branch = branchAt(context, oid);
    if (branch) return { type: "branch", name: branch };
    const isName = label !== undefined && !emptyLabels.has(label) && !/^[0-9a-f]{7,64}\b/.test(label);
    return isName ? { type: "branch", name: label } : commitName(oid);
  };
  const info = (
    ours: [SideName, SideRole],
    theirs: [SideName, SideRole],
    branch: string | null = null,
  ): OperationInfo => ({
    situation,
    operation,
    ours: { name: ours[0], role: ours[1], branch },
    theirs: { name: theirs[0], role: theirs[1], branch },
  });
  const applied = operation?.commits[0];

  switch (situation) {
    case "merge":
      return info(
        [current(), "mergeOurs"],
        [applied ? nameOf(applied, labels?.theirs) : { type: "other" }, "mergeTheirs"],
      );
    case "rebase": {
      const onto = rebase?.onto ?? operation?.onto ?? null;
      const commit = rebase?.commit ?? applied;
      const replayed = (rebase?.done.length ?? operation?.step ?? 1) > 1;
      return info(
        [onto ? nameOf(onto) : { type: "current" }, replayed ? "rebaseOntoReplayed" : "rebaseOnto"],
        [commit ? commitName(commit) : { type: "other" }, "rebaseCommit"],
        rebase?.branch ?? operation?.branch ?? null,
      );
    }
    case "cherryPick":
      return info([current(), "pickOurs"], [applied ? commitName(applied) : { type: "other" }, "pickTheirs"]);
    case "revert":
      return info(
        [current(), "revertOurs"],
        [
          applied
            ? { type: "beforeCommit", oid: applied, subject: context.subjectOf(applied) }
            : { type: "other" },
          "revertTheirs",
        ],
      );
    case "am":
      return info([current(), "amOurs"], [{ type: "patch", step: operation?.step ?? null }, "amTheirs"]);
    case "stash":
      return info([current(), "stashOurs"], [{ type: "stash" }, "stashTheirs"]);
    case "loose": {
      const label = labels?.theirs ?? "";
      const theirs: SideName =
        label === "local"
          ? { type: "localChanges" }
          : emptyLabels.has(label)
            ? { type: "other" }
            : { type: "branch", name: label };
      return info([current(), "looseOurs"], [theirs, "looseTheirs"]);
    }
  }
}

/** Position in a rebase or a series, from 1. The steps of git also count those that are not commits. */
export function progressOf(
  operation: Operation | null,
  rebase: RebaseState | null,
): { step: number; total: number } | null {
  if (rebase && rebase.done.length > 0) {
    return { step: rebase.done.length, total: rebase.done.length + rebase.todo.length };
  }
  if (operation && operation.step !== null && operation.total !== null) {
    return { step: operation.step, total: operation.total };
  }
  return null;
}
