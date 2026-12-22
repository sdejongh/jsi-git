import type { FileDiff } from "@/bindings/FileDiff";
import type { DiffComment } from "@/bindings/forge/DiffComment";
import type { MergeMethod } from "@/bindings/forge/MergeMethod";
import type { Review } from "@/bindings/forge/Review";
import type { ReviewThread } from "@/bindings/forge/ReviewThread";
import { type LineAnchor, type LineAnchorKey, lineAnchorKey } from "@/components/diff";
import { timeOf } from "@/components/forge";

export type Lines = Pick<DiffComment, "oldLine" | "newLine">;

/**
 * The line of a difference as platforms want it: an added line by its new number, a removed one by its old
 * number, and an unchanged one by both. Null for a line that the difference does not contain: platforms
 * refuse comments there.
 */
export function linesAt(diff: FileDiff, { side, line }: LineAnchor): Lines | null {
  if (diff.content.type !== "text") return null;
  for (const hunk of diff.content.hunks)
    for (const { oldLine, newLine } of hunk.lines)
      if ((side === "old" ? oldLine : newLine) === line) return { oldLine, newLine };
  return null;
}

/** Where to show what was written about a line. The new side, when the line is on both. */
export function anchorOf({ oldLine, newLine }: Lines): LineAnchorKey | null {
  if (newLine !== null) return lineAnchorKey({ side: "new", line: newLine });
  return oldLine === null ? null : lineAnchorKey({ side: "old", line: oldLine });
}

export type Event = { type: "thread"; thread: ReviewThread } | { type: "review"; review: Review };

/** The discussion in the order it happened. A review that says nothing is only there for its comments. */
export function timeline(threads: readonly ReviewThread[], reviews: readonly Review[]): Event[] {
  const events = [
    ...threads.map((thread) => ({
      time: timeOf(thread.comments[0]?.createdAt),
      event: { type: "thread", thread } as Event,
    })),
    ...reviews
      .filter(({ state, body }) => body.trim() !== "" || (state !== "commented" && state !== "pending"))
      .map((review) => ({ time: timeOf(review.submittedAt), event: { type: "review", review } as Event })),
  ];
  return events
    .sort((a, b) => (a.time ?? Number.POSITIVE_INFINITY) - (b.time ?? Number.POSITIVE_INFINITY))
    .map(({ event }) => event);
}

/** What the platform can do and the repository allows. A listing may not say what the repository allows. */
export function allowedMethods(
  platform: readonly MergeMethod[],
  repository: readonly MergeMethod[] | undefined,
): MergeMethod[] {
  const allowed = platform.filter((method) => repository?.includes(method));
  return allowed.length > 0 ? allowed : [...platform];
}

/** The branch made here for the pull request of a copy, whose own name may already be taken. */
export const localBranchName = (number: number, source: string | null): string =>
  `pr/${number}${source ? `-${source.replaceAll("/", "-")}` : ""}`;

/** "fix/login-page" becomes "Fix login page". */
export function titleOf(branch: string): string {
  const words = branch
    .slice(branch.lastIndexOf("/") + 1)
    .replace(/[-_]+/g, " ")
    .trim();
  return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}
