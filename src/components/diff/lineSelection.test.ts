import { describe, expect, it } from "vitest";
import type { HunkSelection } from "@/bindings/HunkSelection";
import { createFileDiff, createTextDiff, parseHunks } from "@/ipc/mock/diffs";
import {
  carrySelection,
  emptyLineSelection,
  endRange,
  extendRange,
  selectAllLines,
  startRange,
  toggleHunk,
  toHunkSelections,
} from "./lineSelection";
import { createModel, type LineModel } from "./model";
import { partialBlocker } from "./types";

//                          0    1    2    3    4    5                      6    7    8
const patch = "@@ -1,4 +1,4 @@\n a\n-b\n-c\n+B\n+C\n d\n@@ -20,2 +20,2 @@\n x\n-y\n+Y";
const model = createModel(parseHunks(patch));
const ids = (selection: { ids: ReadonlySet<number> }) => [...selection.ids].sort((a, b) => a - b);

/**
 * `Selection::new` in crates/git-core/src/stage.rs, line by line: the (hunk, line) pairs it keeps, or the
 * error it returns.
 */
function readByGitCore({ hunks }: LineModel, selections: HunkSelection[]): string[] {
  const lines = new Set<string>();
  for (const selected of selections) {
    const hunk = hunks[selected.hunk];
    if (!hunk) throw new Error(`there is no hunk ${selected.hunk}`);
    for (const line of selected.lines ?? hunk.lines.keys()) {
      const found = hunk.lines[line];
      if (!found) throw new Error(`there is no line ${line} in hunk ${selected.hunk}`);
      if (found.kind !== "context") lines.add(`${selected.hunk}.${line}`);
    }
  }
  if (lines.size === 0) throw new Error("no changed line is selected");
  return [...lines];
}

describe("selecting lines", () => {
  it("adds and removes them one by one, ignoring unchanged ones", () => {
    let selection = startRange(model, emptyLineSelection, 1);
    selection = startRange(model, selection, 4);
    expect(ids(selection)).toEqual([1, 4]);
    selection = startRange(model, selection, 1);
    expect(ids(selection)).toEqual([4]);
    expect(ids(startRange(model, selection, 0))).toEqual([4]);
  });

  it("covers a range that can shrink again", () => {
    let selection = startRange(model, startRange(model, emptyLineSelection, 8), 1);
    selection = extendRange(model, selection, 7);
    expect(ids(selection)).toEqual([1, 2, 3, 4, 7, 8]);
    selection = extendRange(model, selection, 2);
    expect(ids(selection)).toEqual([1, 2, 8]);
  });

  it("removes a range that started on a selected line", () => {
    const all = selectAllLines(model);
    expect(ids(extendRange(model, startRange(model, all, 2), 4))).toEqual([1, 7, 8]);
  });

  it("stays in one column, side by side", () => {
    expect(ids(extendRange(model, startRange(model, emptyLineSelection, 1), 7, "old"))).toEqual([1, 2, 7]);
    expect(ids(extendRange(model, startRange(model, emptyLineSelection, 3), 8, "new"))).toEqual([3, 4, 8]);
  });

  it("starts a new range after a move", () => {
    const selection = endRange(startRange(model, emptyLineSelection, 1));
    expect(ids(extendRange(model, selection, 4))).toEqual([1, 4]);
  });

  it("completes a block, then empties it", () => {
    const some = startRange(model, startRange(model, emptyLineSelection, 1), 8);
    const all = toggleHunk(model, some, 0);
    expect(ids(all)).toEqual([1, 2, 3, 4, 8]);
    expect(ids(toggleHunk(model, all, 0))).toEqual([8]);
  });
});

describe("what git-core receives", () => {
  it("is line indices in each hunk, or the hunk alone", () => {
    expect(toHunkSelections(model, new Set([4, 1, 8]))).toEqual([
      { hunk: 0, lines: [1, 4] },
      { hunk: 1, lines: [2] },
    ]);
    expect(toHunkSelections(model, selectAllLines(model).ids)).toEqual([{ hunk: 0 }, { hunk: 1 }]);
    expect(toHunkSelections(model, new Set([0, 5]))).toEqual([]);
  });

  it("means exactly the selected lines, whatever they are", () => {
    const changed = [1, 2, 3, 4, 7, 8];
    const where = (id: number) => (id < 6 ? `0.${id}` : `1.${id - 6}`);
    for (let mask = 1; mask < 2 ** changed.length; mask++) {
      const chosen = changed.filter((_, i) => mask & (1 << i));
      expect(readByGitCore(model, toHunkSelections(model, new Set(chosen)))).toEqual(chosen.map(where));
    }
  });

  it("is not offered when git-core would refuse it", () => {
    const text = createTextDiff("a", patch);
    expect(partialBlocker(text, undefined, "stage")).toBeNull();
    expect(partialBlocker(text, { whitespace: "ignoreAll" }, "stage")).toBe("whitespace");
    const renamed = createTextDiff("a", patch, { change: "renamed", originalPath: "b" });
    expect(partialBlocker(renamed, {}, "stage")).toBe("renamed");
    expect(partialBlocker(renamed, {}, "discard")).toBe("renamed");
    expect(partialBlocker(renamed, {}, "unstage")).toBeNull();
    const link = { canSelectLines: false, oldMode: "120000", newMode: "120000" };
    expect(partialBlocker(createTextDiff("a", patch, link), {}, "stage")).toBe("symlink");
    expect(partialBlocker(createTextDiff("a", patch, { canSelectLines: false }), {}, "stage")).toBe("other");
    expect(partialBlocker(createFileDiff("a", { content: { type: "tooLarge" } }), {}, "stage")).toBe(
      "tooLarge",
    );
  });
});

describe("when the difference changes", () => {
  const state = (text: string, fingerprint: string, path = "a") => {
    const diff = createTextDiff(path, text, { fingerprint });
    return { diff, model: createModel(parseHunks(text)) };
  };
  const before = { ...state(patch, "1"), selection: startRange(model, emptyLineSelection, 8) };

  it("keeps the selection if every line is still there", () => {
    // The first block was staged: the index of the hunk is different.
    const after = state("@@ -20,2 +20,2 @@\n x\n-y\n+Y", "2");
    expect(ids(carrySelection(before, after))).toEqual([2]);
    expect(carrySelection(before, state(patch, "1"))).toBe(before.selection);
  });

  it("drops it entirely otherwise", () => {
    const both = { ...before, selection: selectAllLines(before.model) };
    expect(carrySelection(both, state("@@ -20,2 +20,2 @@\n x\n-y\n+Y", "2"))).toBe(emptyLineSelection);
    expect(carrySelection(before, state(patch.replace("+Y", "+Z"), "2"))).toBe(emptyLineSelection);
    expect(carrySelection(before, state(patch, "1", "other"))).toBe(emptyLineSelection);
  });
});
