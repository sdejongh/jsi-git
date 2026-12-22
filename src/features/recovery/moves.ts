import type { ReflogEntry } from "@/bindings/ReflogEntry";

export const kinds = ["commit", "switch", "reset", "merge", "rebase", "pick", "branch", "remote"] as const;
export type MoveKind = (typeof kinds)[number] | "other";

/** What happened, as a key of the translations with its values. */
export interface Move {
  kind: MoveKind;
  key: string;
  values?: Record<string, string>;
  /** One of the many small moves inside a rebase. */
  isStep?: boolean;
}

const short = (name: string) =>
  name
    .replace(/^refs\/(heads|remotes|tags)\//, "")
    .replace(/^([0-9a-f]{8})[0-9a-f]{32}(?:[0-9a-f]{24})?$/, "$1");

/** Git writes the reflog for itself. This says the same in words, and leaves alone what it does not know. */
export function readMove({ action, message }: Pick<ReflogEntry, "action" | "message">): Move {
  const [, verb = "", detail = ""] = /^(\S+)\s*(.*)$/.exec(action) ?? [];
  const inside = /\((.+)\)/.exec(action)?.[1] ?? "";
  switch (verb.toLowerCase()) {
    case "commit":
      if (inside === "amend") return { kind: "commit", key: "amend" };
      if (inside === "initial") return { kind: "commit", key: "initial" };
      if (inside === "merge") return { kind: "merge", key: "mergeCommit" };
      if (inside === "cherry-pick") return { kind: "pick", key: "pick" };
      return { kind: "commit", key: "commit" };
    case "checkout":
    case "switch": {
      const [, from, to] = /moving from (.+) to (.+)$/.exec(message) ?? [];
      if (!from || !to) return { kind: "switch", key: "switchAny" };
      return { kind: "switch", key: "switch", values: { from: short(from), to: short(to) } };
    }
    case "reset": {
      const [, to] = /moving to (.+)$/.exec(message) ?? [];
      if (!to) return { kind: "reset", key: "resetAny" };
      return { kind: "reset", key: "reset", values: { to: short(to) } };
    }
    case "merge":
      if (!detail) return { kind: "merge", key: "mergeAny" };
      return {
        kind: "merge",
        key: /fast-forward/i.test(message) ? "forward" : "merge",
        values: { from: short(detail) },
      };
    case "pull":
      return inside && inside !== "finish"
        ? { kind: "rebase", key: "rebaseStep", isStep: true }
        : { kind: "remote", key: "pull" };
    case "rebase":
      if (inside === "finish" || detail.startsWith("finished")) return { kind: "rebase", key: "rebase" };
      if (inside === "abort") return { kind: "rebase", key: "rebaseAbort" };
      if (inside === "start") return { kind: "rebase", key: "rebaseStart", isStep: true };
      return { kind: "rebase", key: "rebaseStep", isStep: true };
    case "cherry-pick":
      return { kind: "pick", key: "pick" };
    case "revert":
      return { kind: "pick", key: "revert" };
    case "am":
      return { kind: "pick", key: "am" };
    case "branch":
      if (/^created/i.test(message)) return { kind: "branch", key: "created" };
      if (/^reset/i.test(message)) return { kind: "branch", key: "moved" };
      if (/^renamed/i.test(message)) return { kind: "branch", key: "renamed" };
      return { kind: "branch", key: "moved" };
    case "clone":
      return { kind: "remote", key: "clone" };
    case "fetch":
      return { kind: "remote", key: "fetch" };
    case "update":
      return { kind: "remote", key: "push" };
    default:
      return { kind: "other", key: "other", values: { text: message ? `${action}: ${message}` : action } };
  }
}

export interface MoveFilter {
  text: string;
  kind: MoveKind | "all";
  withSteps: boolean;
}

export type ReadEntry = ReflogEntry & { move: Move; words: string };

export function filterMoves(
  entries: readonly ReadEntry[],
  { text, kind, withSteps }: MoveFilter,
): ReadEntry[] {
  const wanted = text.trim().toLocaleLowerCase();
  return entries.filter(({ move, words, subject, oid, message }) => {
    if (move.isStep && !withSteps) return false;
    if (kind !== "all" && move.kind !== kind) return false;
    if (wanted === "") return true;
    return (
      oid.startsWith(wanted) ||
      [words, subject, message].some((value) => value.toLocaleLowerCase().includes(wanted))
    );
  });
}
