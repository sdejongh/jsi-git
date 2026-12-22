import { describe, expect, it } from "vitest";
import type { FileStatus } from "@/ipc/types";
import { toRows } from "./entries";

const entry = (path: string, values: Partial<FileStatus>): FileStatus => ({
  path,
  originalPath: null,
  kind: "tracked",
  staged: null,
  unstaged: null,
  conflict: null,
  submodule: null,
  ...values,
});

describe("changes", () => {
  it("lists a file twice when it is staged and changed again, conflicts first", () => {
    const rows = toRows([
      entry("b", { staged: "modified", unstaged: "modified" }),
      entry("a", { kind: "untracked" }),
      entry("c", { kind: "conflicted", conflict: "bothModified" }),
    ]);
    expect(rows.map((row) => row.key)).toEqual(["conflicted:c", "staged:b", "unstaged:a", "unstaged:b"]);
  });
});
