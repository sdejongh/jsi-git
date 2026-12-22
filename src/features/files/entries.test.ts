import { describe, expect, it } from "vitest";
import type { FileStatus } from "@/bindings/FileStatus";
import type { TreeEntry } from "@/bindings/TreeEntry";
import { ancestorsOf, type Entry, filterEntries, nameOf, parentOf, worktreeEntries } from "./entries";

const entry = (path: string, kind: TreeEntry["kind"] = "file"): TreeEntry => ({
  name: nameOf(path),
  path,
  kind,
  mode: "100644",
  oid: "a".repeat(40),
  size: 1,
});

const status = (path: string, values: Partial<FileStatus>): FileStatus => ({
  path,
  originalPath: null,
  kind: "tracked",
  staged: null,
  unstaged: null,
  conflict: null,
  submodule: null,
  ...values,
});

const summary = (entries: Entry[]) => entries.map((it) => [it.path, it.kind, it.mark ?? null]);

describe("paths", () => {
  it("splits on slashes only, whatever else the names hold", () => {
    const path = "a b/two\nlines/caf\0e9.txt";
    expect(nameOf(path)).toBe("caf\0e9.txt");
    expect(parentOf(path)).toBe("a b/two\nlines");
    expect(ancestorsOf(path)).toEqual(["a b", "a b/two\nlines"]);
    expect(parentOf("top")).toBeNull();
  });
});

describe("the working tree, from the last commit and the status", () => {
  const committed = [entry("src", "directory"), entry("gone.txt"), entry("old name"), entry("same.txt")];

  it("adds new files, removes deleted ones and follows renames", () => {
    const result = worktreeEntries(
      committed,
      [
        status("gone.txt", { unstaged: "deleted" }),
        status("new\nname", { staged: "renamed", originalPath: "old name" }),
        status("fresh.txt", { kind: "untracked" }),
        status("build.log", { kind: "ignored" }),
      ],
      null,
    );
    expect(summary(result)).toEqual([
      ["src", "directory", null],
      ["fresh.txt", "file", "untracked"],
      ["new\nname", "file", "renamed"],
      ["same.txt", "file", null],
    ]);
  });

  it("shows a new folder and marks a folder with changes inside", () => {
    const result = worktreeEntries(
      [entry("src", "directory")],
      [status("src/a.rs", { unstaged: "modified" }), status("notes/", { kind: "untracked" })],
      null,
    );
    expect(summary(result)).toEqual([
      ["notes", "directory", "untracked"],
      ["src", "directory", "modified"],
    ]);
  });

  it("filters the folders already read", () => {
    const folders = new Map([
      ["", [entry("docs", "directory")]],
      ["docs", [entry("docs/Accès refusé.md")]],
    ]);
    expect(filterEntries(folders, "ACCÈS").map((it) => it.path)).toEqual(["docs/Accès refusé.md"]);
  });
});
