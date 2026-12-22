import { describe, expect, it } from "vitest";
import { createDiff } from "@/ipc/mock/data";
import type { StatusEntry } from "@/ipc/types";
import { toRows } from "./entries";
import { parseDiff } from "./parseDiff";

const entry = (path: string, values: Partial<StatusEntry>): StatusEntry => ({
  path,
  origPath: null,
  index: null,
  worktree: null,
  conflicted: false,
  additions: null,
  deletions: null,
  ...values,
});

describe("changes", () => {
  it("lists a file twice when it is staged and changed again, conflicts first", () => {
    const rows = toRows([
      entry("b", { index: "modified", worktree: "modified" }),
      entry("a", { worktree: "untracked" }),
      entry("c", { worktree: "modified", conflicted: true }),
    ]);
    expect(rows.map((row) => row.key)).toEqual(["conflicted:c", "staged:b", "unstaged:a", "unstaged:b"]);
  });

  it("numbers the lines of a diff", () => {
    const lines = parseDiff(createDiff("README.md"));
    expect(lines.map(({ type, oldNumber, newNumber }) => [type[0], oldNumber, newNumber])).toEqual([
      ["h", null, null],
      ["c", 1, 1],
      ["c", 2, 2],
      ["r", 3, null],
      ["a", null, 3],
      ["a", null, 4],
      ["c", 4, 5],
      ["c", 5, 6],
      ["a", null, 7],
    ]);
  });
});
