import { describe, expect, it } from "vitest";
import type { FileStatus } from "@/bindings/FileStatus";
import { predictMove } from "@/ipc/stage";
import {
  type ChangeRow,
  filterRows,
  followSelection,
  marksOf,
  movable,
  moveBetween,
  nextKey,
  pathsOf,
  rowsOfKeys,
  toNodes,
  toRows,
} from "./entries";
import { isValidPath } from "./RenameDialog";

const file = (path: string, values: Partial<FileStatus> = {}): FileStatus => ({
  path,
  originalPath: null,
  kind: "tracked",
  staged: null,
  unstaged: null,
  conflict: null,
  submodule: null,
  ...values,
});
const untracked = (path: string) => file(path, { kind: "untracked" });

const files = [
  file("src/b.ts", { staged: "modified", unstaged: "modified" }),
  file("src/a.ts", { unstaged: "deleted" }),
  file("src/deep/only/c d.ts", { unstaged: "modified" }),
  file("new/été.ts", { staged: "renamed", originalPath: "old/été.ts" }),
  untracked("notes\n.md"),
  untracked("fixtures/"),
  file("war.ts", { kind: "conflicted" }),
];
const rows = toRows(files);
const keys = (list: readonly ChangeRow[]) => list.map((row) => row.key);
const row = (key: string) => rows.find((item) => item.key === key) as ChangeRow;

describe("rows", () => {
  it("groups the files in the order of the screen, twice when partly staged", () => {
    expect(keys(rows)).toEqual([
      "conflicted:war.ts",
      "staged:new/été.ts",
      "staged:src/b.ts",
      "unstaged:src/a.ts",
      "unstaged:src/b.ts",
      "unstaged:src/deep/only/c d.ts",
      "untracked:fixtures/",
      "untracked:notes\n.md",
    ]);
    expect(rows.filter((item) => item.isPartial).map((item) => item.path)).toEqual(["src/b.ts", "src/b.ts"]);
  });

  it("filters by every word, former names included", () => {
    expect(keys(filterRows(rows, "SRC b"))).toEqual(["staged:src/b.ts", "unstaged:src/b.ts"]);
    expect(keys(filterRows(rows, "old"))).toEqual(["staged:new/été.ts"]);
    expect(filterRows(rows, "  ")).toBe(rows);
  });

  it("makes folders, joining those that hold nothing else", () => {
    const [group] = toNodes(rows, "tree").filter((node) => node.key === "unstaged");
    const [src] = group?.children ?? [];
    expect(src?.data).toMatchObject({ type: "folder", label: "src", count: 3 });
    expect(src?.children?.[0]?.data).toMatchObject({ type: "folder", label: "deep/only", count: 1 });
    expect(src?.children?.map((node) => node.key).slice(1)).toEqual([
      "unstaged:src/a.ts",
      "unstaged:src/b.ts",
    ]);
  });

  it("finds the files of a folder or of a group", () => {
    expect(keys(rowsOfKeys(rows, ["folder:unstaged:src/deep/"]))).toEqual(["unstaged:src/deep/only/c d.ts"]);
    expect(rowsOfKeys(rows, ["untracked"])).toHaveLength(2);
    expect(keys(rowsOfKeys(rows, ["staged:src/b.ts", "staged"]))).toHaveLength(2);
  });

  it("says what is special about a file", () => {
    const detail = { path: "x", originalPath: null, change: "modified", additions: 1, deletions: 1 } as const;
    const modes = (oldMode: string, newMode: string) =>
      marksOf(row("unstaged:src/a.ts"), { ...detail, oldMode, newMode, isSubmodule: false } as never);
    expect(modes("100644", "100755")).toEqual(["mode"]);
    expect(modes("100644", "120000")).toEqual(["symlink"]);
    expect(marksOf(row("untracked:fixtures/"), undefined)).toEqual(["nested"]);
  });
});

describe("moves", () => {
  it("only moves between the commit and the rest", () => {
    expect(moveBetween("unstaged", "staged")).toBe("stage");
    expect(moveBetween("untracked", "staged")).toBe("stage");
    expect(moveBetween("staged", "untracked")).toBe("unstage");
    expect(moveBetween("untracked", "unstaged")).toBeNull();
    expect(moveBetween("conflicted", "staged")).toBeNull();
    expect(moveBetween("ignored", "staged")).toBeNull();
  });

  it("gives git both names of a rename", () => {
    expect(pathsOf([row("staged:new/été.ts"), row("staged:src/b.ts")])).toEqual([
      "new/été.ts",
      "old/été.ts",
      "src/b.ts",
    ]);
  });

  it("discards what is not staged before what is", () => {
    expect(keys(movable(rows, "discard"))).not.toContain("staged:src/b.ts");
    expect(keys(movable([row("staged:src/b.ts")], "discard"))).toEqual(["staged:src/b.ts"]);
    expect(movable([row("conflicted:war.ts")], "discard")).toEqual([]);
  });

  it("goes on with the next file, then the previous, then what is left to do", () => {
    expect(nextKey(rows, new Set(["unstaged:src/a.ts"]))).toBe("unstaged:src/b.ts");
    expect(nextKey(rows, new Set(["unstaged:src/deep/only/c d.ts"]))).toBe("unstaged:src/b.ts");
    expect(nextKey(rows, new Set(["staged:new/été.ts", "staged:src/b.ts"]))).toBe("conflicted:war.ts");
    expect(nextKey([row("staged:src/b.ts")], new Set(["staged:src/b.ts"]))).toBeNull();
  });

  it("follows a file that changed group elsewhere", () => {
    expect(followSelection(rows, ["untracked:src/a.ts"])).toEqual(["unstaged:src/a.ts"]);
    expect(followSelection(rows, ["unstaged:gone.ts"])).toEqual(["unstaged:gone.ts"]);
  });

  it("shows the result before git answers", () => {
    const moved = (kind: Parameters<typeof predictMove>[1], ...paths: string[]) =>
      keys(toRows(predictMove(files, kind, new Set(paths))));
    expect(moved("stage", "src/b.ts")).toContain("staged:src/b.ts");
    expect(moved("stage", "src/b.ts")).not.toContain("unstaged:src/b.ts");
    expect(moved("stage", "fixtures/")).toContain("staged:fixtures/");
    expect(moved("unstage", "new/été.ts")).toEqual(
      expect.arrayContaining(["untracked:new/été.ts", "unstaged:old/été.ts"]),
    );
    expect(moved("discard", "src/b.ts", "src/a.ts")).not.toContain("unstaged:src/b.ts");
    expect(moved("discard", "src/b.ts")).toContain("staged:src/b.ts");
    expect(moved("discardStaged", "src/b.ts").join()).not.toContain("src/b.ts");
    expect(moved("discard", "war.ts")).toContain("conflicted:war.ts");
  });
});

it("refuses to rename outside of the repository", () => {
  for (const path of ["", "../x", "/etc/x", "a//b", "a/", ".git/config", "a/.GIT/x", "C:/x", "a\\b"])
    expect(isValidPath(path), path).toBe(false);
  for (const path of ["a b/ç.ts", ".github/x.yml", "...", "-x"]) expect(isValidPath(path), path).toBe(true);
});
