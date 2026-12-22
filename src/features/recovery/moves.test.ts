import { describe, expect, it } from "vitest";
import { filterMoves, type ReadEntry, readMove } from "./moves";

const read = (said: string) => {
  const [action = "", message = ""] = said.split(/: (.*)/s);
  return readMove({ action, message });
};

describe("reading the reflog", () => {
  it("says what happened in words", () => {
    expect(read("commit: Add a parser").key).toBe("commit");
    expect(read("commit (amend): Add a parser").key).toBe("amend");
    expect(read("checkout: moving from main to feat/a b").values).toEqual({ from: "main", to: "feat/a b" });
    expect(read("reset: moving to HEAD~2").values).toEqual({ to: "HEAD~2" });
    expect(read("merge feat/x: Fast-forward")).toMatchObject({ key: "forward", values: { from: "feat/x" } });
    expect(read("merge refs/heads/feat/x: Merge made by the 'ort' strategy.")).toMatchObject({
      key: "merge",
      values: { from: "feat/x" },
    });
    expect(read("branch: Created from HEAD").key).toBe("created");
    expect(read("update by push").kind).toBe("remote");
  });

  it("shortens ids, and keeps names that only look like them", () => {
    expect(read(`checkout: moving from ${"a1".repeat(20)} to deadbeef`).values).toEqual({
      from: "a1a1a1a1",
      to: "deadbeef",
    });
  });

  it("tells the result of a rebase from its steps", () => {
    expect(read("rebase (finish): returning to refs/heads/main").isStep).toBeUndefined();
    expect(read("rebase -i (finish): returning to refs/heads/main").isStep).toBeUndefined();
    expect(read("rebase (pick): Add a parser").isStep).toBe(true);
    expect(read("rebase (start): checkout main").isStep).toBe(true);
    expect(read("pull --rebase (pick): Add a parser").isStep).toBe(true);
    expect(read("pull --rebase (finish): returning to refs/heads/main").key).toBe("pull");
  });

  it("shows what it does not know as it is", () => {
    expect(read("git-svn: updated trunk")).toEqual({
      kind: "other",
      key: "other",
      values: { text: "git-svn: updated trunk" },
    });
  });
});

describe("filtering", () => {
  const entry = (said: string, words: string, subject: string, oid: string): ReadEntry => ({
    index: 0,
    oid,
    time: 0,
    name: "",
    email: "",
    action: "",
    message: "",
    subject,
    move: read(said),
    words,
  });
  const entries = [
    entry("commit: x", "Committed", "Add a parser", "aa11"),
    entry("rebase (pick): x", "Step of a rebase", "Fix the parser", "bb22"),
    entry("reset: moving to HEAD~1", "Moved to HEAD~1", "Start", "cc33"),
  ];
  const find = (values: Partial<Parameters<typeof filterMoves>[1]>) =>
    filterMoves(entries, { text: "", kind: "all", withSteps: false, ...values }).map(({ oid }) => oid);

  it("hides the steps of a rebase unless asked", () => {
    expect(find({})).toEqual(["aa11", "cc33"]);
    expect(find({ withSteps: true })).toEqual(["aa11", "bb22", "cc33"]);
  });

  it("looks in the words, the commit and its id", () => {
    expect(find({ text: "MOVED" })).toEqual(["cc33"]);
    expect(find({ text: "parser", withSteps: true })).toEqual(["aa11", "bb22"]);
    expect(find({ text: "cc3" })).toEqual(["cc33"]);
    expect(find({ kind: "reset" })).toEqual(["cc33"]);
  });
});
