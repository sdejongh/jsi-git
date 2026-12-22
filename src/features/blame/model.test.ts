import { beforeEach, describe, expect, it } from "vitest";
import type { Blame } from "@/bindings/Blame";
import type { BlameCommit } from "@/bindings/BlameCommit";
import { AGES, ageBuckets, blameModel, before as earlier, startsHunk } from "./model";
import { useBlameStore } from "./store";

const person = (time: number) => ({ name: "A", email: "a@b.c", time, utcOffset: 0 });
const commit = (oid: string, time: number, isUncommitted = false): BlameCommit => ({
  oid,
  author: person(time),
  committer: person(time),
  subject: oid,
  isBoundary: false,
  isUncommitted,
});
const line = (number: number, originalNumber: number) => ({
  number,
  originalNumber,
  text: `line ${number}`,
  isIgnored: false,
  isUnblamable: false,
});

const blame: Blame = {
  commits: [commit("new", 300), commit("old", 100)],
  hunks: [
    { commit: 0, path: "b", previous: { oid: "parent", path: "former\nname" }, lines: [line(1, 7)] },
    { commit: 1, path: "b", previous: null, lines: [line(2, 2), line(3, 3)] },
  ],
};

describe("blame model", () => {
  const model = blameModel(blame);

  it("indexes each line by its block", () => {
    expect([...model.hunkOf]).toEqual([0, 1, 1]);
    expect([0, 1, 2].map((i) => startsHunk(model, i))).toEqual([true, true, false]);
  });

  it("goes before a change under the former name, near the same line", () => {
    expect(earlier(model, 0)).toEqual({ path: "former\nname", revision: "parent", line: 7 });
    expect(earlier(model, 1)).toBeNull();
  });

  it("ranks ages, with lines not committed the newest", () => {
    expect(ageBuckets([commit("a", 1), commit("b", 1000), commit("c", 999_999)])).toEqual([0, 2, AGES - 1]);
    expect(ageBuckets([commit("a", 5), commit("z", 9, true)])).toEqual([AGES - 1, AGES - 1]);
  });
});

describe("blame navigation", () => {
  const { open, go, back } = useBlameStore.getState();
  const trail = () => useBlameStore.getState().repos.r?.trail;
  beforeEach(() => useBlameStore.setState({ repos: {} }));

  it("remembers the line that was left, and comes back to it", () => {
    open("r", { path: "f", revision: null, line: 1 });
    go("r", 40, { path: "f", revision: "p1", line: 38 });
    go("r", 12, { path: "g", revision: "p2", line: 9 });
    back("r");
    expect(trail()?.at(-1)).toEqual({ path: "f", revision: "p1", line: 12 });
    back("r");
    expect(trail()).toEqual([{ path: "f", revision: null, line: 40 }]);
    back("r");
    expect(trail()).toHaveLength(1);
  });
});
