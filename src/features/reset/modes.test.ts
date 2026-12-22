import { describe, expect, it } from "vitest";
import type { FileStatus } from "@/ipc/types";
import { blockingFiles, lostChanges } from "./modes";

const file = (path: string, values: Partial<FileStatus>): FileStatus => ({
  path,
  originalPath: null,
  kind: "tracked",
  staged: null,
  unstaged: null,
  conflict: null,
  submodule: null,
  ...values,
});
const files = [
  file("staged", { staged: "modified" }),
  file("changed", { unstaged: "modified" }),
  file("both", { staged: "modified", unstaged: "modified" }),
  file("new", { kind: "untracked" }),
];

describe("what a reset does to local changes", () => {
  it("loses nothing when the files stay", () => {
    for (const mode of ["soft", "mixed", "keep"] as const) expect(lostChanges(mode, files)).toEqual([]);
  });

  it("loses all but new files with hard, and what is only staged with merge", () => {
    expect(lostChanges("hard", files)).toEqual(["staged", "changed", "both"]);
    expect(lostChanges("merge", files)).toEqual(["staged"]);
  });

  it("knows when git will refuse", () => {
    expect(blockingFiles("keep", files, ["changed", "other"])).toEqual(["changed"]);
    expect(blockingFiles("merge", files, ["changed"])).toEqual(["changed", "both"]);
    expect(blockingFiles("hard", files, ["changed"])).toEqual([]);
  });
});
