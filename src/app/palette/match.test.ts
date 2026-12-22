import { describe, expect, it } from "vitest";
import { matchText } from "./match";

describe("matchText", () => {
  it("ignores accents and case", () => {
    expect(matchText(["Ouvrir un dépôt"], "DEPOT")).toBeGreaterThan(0);
  });

  it("needs every word, in any order, and prefers the start of words", () => {
    expect(matchText(["Copy branch name"], "name copy")).toBeGreaterThan(0);
    expect(matchText(["Copy branch name"], "copy tag")).toBe(0);
    expect(matchText(["Pull"], "pu")).toBeGreaterThan(matchText(["Repull"], "pu"));
  });
});
