import type { DiffOptions } from "@/bindings/DiffOptions";
import type { FileDiff } from "@/bindings/FileDiff";
import type { PartialChange } from "@/bindings/PartialChange";

/** The version of the file a line belongs to. */
export type Side = "old" | "new";

/** What the user can do with a part of the changes. The caller does it; the viewer only asks. */
export interface DiffAction {
  kind: "stage" | "unstage" | "discard";
  /**
   * Some lines or blocks were chosen. `change` is ready for `stage_lines`, `unstage_lines` or
   * `discard_lines`. Buttons are disabled until the returned promise settles. The selection goes away when
   * the new difference arrives, so nothing is lost if the action fails.
   */
  onLines: (change: PartialChange) => unknown;
  /** The whole file, offered when git cannot separate its lines. */
  onFile: () => unknown;
}

/** Hidden lines that did not change. Numbers start from 1. */
export interface ContextRange {
  oldStart: number;
  newStart: number;
  count: number;
}

/** A line of one version of the file, to attach something to it. */
export interface LineAnchor {
  side: Side;
  line: number;
}

export type LineAnchorKey = `${Side}:${number}`;

/** Key of `annotations`. */
export const lineAnchorKey = ({ side, line }: LineAnchor): LineAnchorKey => `${side}:${line}`;

/** Why only the whole file can be acted on. */
export type Blocker =
  | "binary"
  | "conflict"
  | "noLines"
  | "other"
  | "renamed"
  | "submodule"
  | "symlink"
  | "tooLarge"
  | "typeChanged"
  | "whitespace";

const contentBlockers = {
  binary: "binary",
  combined: "conflict",
  submodule: "submodule",
  tooLarge: "tooLarge",
  unchanged: "noLines",
} as const;

/** The same rules as `apply` in crates/git-core/src/stage.rs. */
export function partialBlocker(
  diff: FileDiff,
  options: DiffOptions | undefined,
  kind: DiffAction["kind"],
): Blocker | null {
  if (diff.content.type !== "text") return contentBlockers[diff.content.type];
  if (options?.whitespace && options.whitespace !== "show") return "whitespace";
  if (diff.change === "typeChanged") return "typeChanged";
  if (diff.oldMode === "120000" || diff.newMode === "120000") return "symlink";
  if (!diff.canSelectLines) return "other";
  if (diff.change === "renamed" && kind !== "unstage") return "renamed";
  return null;
}
