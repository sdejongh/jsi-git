import { describe, expect, it } from "vitest";
import { characterAt, excerpt, type Matching, matchRanges } from "./highlight";
import { resultRows } from "./rows";
import { emptyForm, pathspecsOf, queryOf } from "./store";

const matching = (values: Partial<Matching>): Matching => ({
  pattern: "a.c",
  syntax: "fixed",
  ignoreCase: false,
  wholeWords: false,
  ...values,
});

describe("highlighting", () => {
  it("takes a fixed text literally", () => {
    expect(matchRanges("abc a.c A.C", matching({}), 5)).toEqual([[4, 7]]);
    expect(matchRanges("a.c A.C", matching({ ignoreCase: true }), 1)).toEqual([
      [0, 3],
      [4, 7],
    ]);
  });

  it("keeps whole words whole, with accents", () => {
    expect(matchRanges("été étés", matching({ pattern: "été", wholeWords: true }), 1)).toEqual([[0, 3]]);
  });

  it("falls back to the column git gives, counted in bytes", () => {
    expect(characterAt("é=x", 4)).toBe(2);
    expect(matchRanges("é=x", matching({ pattern: "\\(x", syntax: "regex" }), 4)).toEqual([[2, 3]]);
  });

  it("cuts a long line around its match", () => {
    const text = `${"a".repeat(500)}needle${"b".repeat(500)}`;
    const shown = excerpt(text, [[500, 506]]);
    expect(shown.cutStart && shown.cutEnd).toBe(true);
    const [start, end] = shown.ranges[0] ?? [0, 0];
    expect(shown.text.slice(start, end)).toBe("needle");
  });
});

describe("the query", () => {
  it("turns included and excluded paths into pathspecs", () => {
    expect(pathspecsOf({ include: "*.rs, docs/ ,", exclude: "vendor/" })).toEqual([
      "*.rs",
      "docs/",
      ":(exclude)vendor/",
    ]);
  });

  it("does not look into submodules among untracked files", () => {
    const form = { ...emptyForm, pattern: "x", where: "ignored" as const, submodules: true };
    expect(queryOf(form, 10)).toMatchObject({
      scope: { type: "untracked", ignored: true },
      submodules: false,
      maxResults: 10,
    });
  });

  it("lists files then lines, telling where lines were left out", () => {
    const line = (number: number, column: number | null) => ({ number, column, text: "" });
    const results = {
      files: [{ path: "a", lines: [line(1, 1), line(2, null), line(9, 3)] }],
      matches: 2,
      truncated: false,
    };
    const rows = resultRows(results, new Set());
    expect(rows[0]).toMatchObject({ type: "file", matches: 2 });
    expect(rows.map((row) => row.type === "line" && row.isAfterGap)).toEqual([false, false, false, true]);
    expect(resultRows(results, new Set(["a"]))).toHaveLength(1);
  });
});
