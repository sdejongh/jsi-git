import { describe, expect, it } from "vitest";
import type { FileStatus } from "@/bindings/FileStatus";
import type { TreeEntry } from "@/bindings/TreeEntry";
import { ancestorsOf, type Entry, markEntries, matchingPaths, nameOf, parentOf } from "./entries";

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

describe("the working tree", () => {
  it("marks files, and folders with changes inside", () => {
    const result = markEntries(
      [
        entry("notes", "directory"),
        entry("src", "directory"),
        entry("fresh.txt"),
        entry("new\nname"),
        entry("same.txt"),
      ],
      [
        status("src/a.rs", { unstaged: "modified" }),
        status("notes/", { kind: "untracked" }),
        status("new\nname", { staged: "renamed", originalPath: "old name" }),
        status("fresh.txt", { kind: "untracked" }),
        status("build.log", { kind: "ignored" }),
      ],
      null,
    );
    expect(summary(result)).toEqual([
      ["notes", "directory", "untracked"],
      ["src", "directory", "modified"],
      ["fresh.txt", "file", "untracked"],
      ["new\nname", "file", "renamed"],
      ["same.txt", "file", null],
    ]);
  });

  it("marks everything inside a new folder", () => {
    const result = markEntries([entry("notes/a.txt")], [status("notes/", { kind: "untracked" })], "notes");
    expect(summary(result)).toEqual([["notes/a.txt", "file", "untracked"]]);
  });

  it("finds paths, those whose name holds the text first", () => {
    const paths = ["docs/accès/list.md", "docs/Accès refusé.md", "src/main.rs"];
    expect(matchingPaths(paths, "ACCÈS")).toEqual(["docs/Accès refusé.md", "docs/accès/list.md"]);
  });
});
