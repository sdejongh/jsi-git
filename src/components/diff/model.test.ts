import { describe, expect, it } from "vitest";
import { parseHunks, rustPatch } from "@/ipc/mock/diffs";
import {
  buildCombinedRows,
  buildRows,
  columnsOf,
  createModel,
  type DiffRow,
  findRow,
  gapBefore,
  hunkOf,
  mayContinue,
  originOf,
  type Revealed,
  rangeToReveal,
} from "./model";

const options = {
  split: false,
  expandable: true,
  contextLines: 3,
  revealed: new Map(),
  annotated: new Set(),
};
const patch = `@@ -11,5 +11,6 @@ fn a
 one
-two
-three
+2
+3
+4
 four
 five
 six
@@ -60,1 +61,0 @@
-gone`;
const model = createModel(parseHunks(patch));
const build = (values: object = {}) => buildRows(model, { ...options, ...values } as never);
const shape = (rows: DiffRow[]) =>
  rows.map((row) => (row.type === "pair" ? `${row.old ?? "."}|${row.new ?? "."}` : row.key));

describe("rows", () => {
  it("follow the lines in a single column", () => {
    expect(shape(build({ expandable: false }))).toEqual([
      "h0",
      ...["l0", "l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8"],
      "h1",
      "l9",
    ]);
  });

  it("face each deleted line with an added one, side by side", () => {
    expect(shape(build({ split: true, expandable: false }))).toEqual([
      "h0",
      ...["0|0", "1|3", "2|4", ".|5", "6|6", "7|7", "8|8"],
      "h1",
      "9|.",
    ]);
  });

  it("keep the place of a line when the layout changes", () => {
    const split = build({ split: true });
    expect(split[findRow(split, "l4")]).toMatchObject({ old: 2, new: 4 });
    const unified = build();
    expect(unified[findRow(unified, "l2")]).toMatchObject({ type: "line", id: 2 });
    expect(findRow(unified, "l99")).toBe(-1);
    expect(findRow(unified, null)).toBe(-1);
  });

  it("insert what is attached under its line, on the right side", () => {
    const annotated = new Set(["old:12", "new:12", "new:15"]);
    expect(build({ annotated }).filter((row) => row.type === "annotation")).toEqual([
      { type: "annotation", key: "al1", old: "old:12", new: null },
      { type: "annotation", key: "al3", old: null, new: "new:12" },
      { type: "annotation", key: "al6", old: null, new: "new:15" },
    ]);
    expect(build({ annotated, split: true }).filter((row) => row.type === "annotation")[0]).toEqual({
      type: "annotation",
      key: "al1",
      old: "old:12",
      new: "new:12",
    });
  });
});

describe("hidden lines", () => {
  it("are counted, even next to an empty range", () => {
    expect(gapBefore(model.hunks, 0)).toEqual({ index: 0, oldStart: 1, newStart: 1, count: 10 });
    // `+61,0` means after line 61.
    expect(gapBefore(model.hunks, 1)).toEqual({ index: 1, oldStart: 16, newStart: 17, count: 45 });
    expect(gapBefore(model.hunks, 2)).toEqual({ index: 2, oldStart: 61, newStart: 62, count: null });
  });

  it("are revealed from either end, then together", () => {
    const gap = gapBefore(model.hunks, 1);
    expect(rangeToReveal(gap, undefined, "top")).toEqual({ oldStart: 16, newStart: 17, count: 20 });
    expect(rangeToReveal(gap, undefined, "bottom")).toEqual({ oldStart: 41, newStart: 42, count: 20 });
    const revealed: Revealed = { top: Array(20).fill("t"), bottom: Array(20).fill("b") };
    expect(rangeToReveal(gap, revealed, "bottom")).toEqual({ oldStart: 36, newStart: 37, count: 5 });
    const rows = build({ revealed: new Map([[1, revealed]]) });
    const at = rows.findIndex((row) => row.key === "h1");
    expect(rows[at]).toMatchObject({ hidden: 5 });
    expect(rows[at - 1]).toMatchObject({ type: "context", oldLine: 35, newLine: 36 });
    expect(rows[at + 1]).toMatchObject({ type: "context", oldLine: 41, newLine: 42 });
  });

  it("are not promised past the end of the file", () => {
    const hunks = (text: string) => parseHunks(text);
    expect(mayContinue(hunks("@@ -1,2 +1,3 @@\n a\n+b\n c"), 3)).toBe(false);
    expect(mayContinue(hunks("@@ -1,3 +1,4 @@\n+b\n c\n d\n e"), 3)).toBe(true);
    expect(mayContinue(hunks("@@ -1,3 +1,4 @@\n+b\n c\n d\n e\n\\ No newline at end of file"), 3)).toBe(
      false,
    );
  });
});

it("finds the hunk of a line, and notices changed line endings", () => {
  const rust = createModel(parseHunks(rustPatch));
  for (const [hunk, start] of rust.starts.entries()) {
    expect(hunkOf(rust, start)).toBe(hunk);
    if (start > 0) expect(hunkOf(rust, start - 1)).toBe(hunk - 1);
  }
  expect(rust.additions + rust.deletions).toBe(rust.changes.reduce((a, b) => a + b));
  expect(createModel(parseHunks("@@ -1 +1 @@\n-a\r\n+a")).endingChanges).toEqual([true]);
  expect(createModel(parseHunks("@@ -1 +1 @@\n-a\r\n+b\r")).endingChanges).toEqual([false]);
});

it("tells where the lines of a conflict come from", () => {
  const kinds = { "+": "added", "-": "deleted", " ": "context" } as const;
  const line = (marks: string, text = "") => ({
    sides: [...marks].map((mark) => kinds[mark as " "]),
    newLine: 1,
    text,
    ending: "lf" as const,
  });
  expect(["  ", " +", "+ ", "++", "- ", "--"].map((marks) => originOf(line(marks)))).toEqual([
    "both",
    "ours",
    "theirs",
    "neither",
    "removed",
    "removed",
  ]);
  const markers = ["<<<<<<< HEAD", "||||||| 3f1c9a2", "=======", ">>>>>>> topic", "======== title", "code"];
  const hunk = { newStart: 1, newCount: 6, heading: "", lines: markers.map((text) => line("++", text)) };
  expect(buildCombinedRows([hunk]).flatMap((row) => (row.type === "combined" ? [row.marker] : []))).toEqual([
    "ours",
    "base",
    "separator",
    "theirs",
    null,
    null,
  ]);
});

it("measures text in columns", () => {
  expect(columnsOf("abc", 4)).toBe(3);
  expect(columnsOf("\ta\tb", 4)).toBe(9);
  expect(columnsOf("été", 4)).toBe(3);
  expect(columnsOf("変更", 4)).toBe(4);
  expect(columnsOf("👍", 4)).toBe(2);
});
