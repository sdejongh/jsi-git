import { describe, expect, it } from "vitest";
import type { BisectState } from "@/bindings/BisectState";
import { answersOf, emptyForm, phaseOf, startOptions, termsError, verdictWord } from "./model";

const state: BisectState = {
  terms: { bad: "slow", good: "fast" },
  start: "main",
  current: "c",
  bad: "b",
  good: ["g1", "g2"],
  skipped: ["s"],
  paths: [],
  remaining: 4,
  steps: 2,
  outcome: null,
  firstParent: false,
  noCheckout: false,
  setAside: false,
};

describe("bisect", () => {
  it("waits until both ends are known", () => {
    expect(phaseOf({ ...state, good: [] })).toBe("waiting");
    expect(phaseOf(state)).toBe("testing");
    expect(phaseOf({ ...state, outcome: { type: "found", commit: "c" } })).toBe("found");
  });

  it("uses the words of the search", () => {
    expect(verdictWord("good", state.terms)).toBe("fast");
    expect(verdictWord("skip", state.terms)).toBe("skip");
  });

  it("knows what stopping would forget", () => {
    expect(answersOf(state).map((it) => it.oid)).toEqual(["g2", "s"]);
  });

  it("wants two different words or none, and one path per line", () => {
    expect(termsError(emptyForm)).toBeNull();
    expect(termsError({ ...emptyForm, badTerm: "slow" })).toBe("both");
    expect(termsError({ ...emptyForm, badTerm: "a b", goodTerm: "ok" })).toBe("characters");
    expect(termsError({ ...emptyForm, badTerm: "x", goodTerm: "x" })).toBe("same");
    expect(startOptions({ ...emptyForm, paths: "a b\n\nc" }).paths).toEqual(["a b", "c"]);
  });
});
