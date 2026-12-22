import { describe, expect, it } from "vitest";
import {
  hasComments,
  joinMessage,
  parsePerson,
  splitMessage,
  splitTemplate,
  toCommitDate,
  wrapText,
} from "./message";

describe("messages", () => {
  it("splits and joins without changing the text", () => {
    const text = "feat: summary\n\nFirst line\n\n  indented\nlast";
    expect(joinMessage(splitMessage(text))).toBe(text);
    expect(splitMessage("one\ntwo\r\nthree\n")).toEqual({ summary: "one", description: "two\nthree" });
    expect(joinMessage({ summary: " only ", description: " \n" })).toBe("only");
  });

  it("leaves the summary to write when a template starts with a comment", () => {
    expect(splitTemplate("\n# Help\n\nWhy:\n", "#")).toEqual({ summary: "", description: "# Help\n\nWhy:" });
    expect(splitTemplate("; Help", ";").summary).toBe("");
    expect(splitTemplate("[TICKET] \n\nWhy:", "#").summary).toBe("[TICKET] ");
    expect(hasComments("a\n;b", ";")).toBe(true);
    expect(hasComments("a #b", "#")).toBe(false);
  });

  it("wraps paragraphs and nothing else", () => {
    const long = "word ".repeat(20).trim();
    expect(
      wrapText(long, 40)
        .split("\n")
        .every((line) => line.length <= 40),
    ).toBe(true);
    expect(wrapText(`- ${long}`, 40).split("\n")[1]).toMatch(/^ {2}word/);
    for (const kept of [`    ${long}`, `> ${long}`, `See-also: ${long}`, "x".repeat(90), "short\nlines"])
      expect(wrapText(kept, 40)).toBe(kept);
  });
});

it("reads people", () => {
  expect(parsePerson(" Zoé Petit <zoe@example.org> ")).toEqual({
    name: "Zoé Petit",
    email: "zoe@example.org",
  });
  for (const text of ["Zoé", "<a@b>", "Zoé <a b@c>", "Zoé <zoe>", "A\nB <a@b>"])
    expect(parsePerson(text)).toBeNull();
});

it("keeps the time zone of the computer in dates", () => {
  const date = new Date(2026, 1, 3, 14, 5);
  expect(toCommitDate("2026-02-03T14:05")).toEqual({
    time: date.getTime() / 1000,
    utcOffset: 0 - date.getTimezoneOffset(),
  });
  expect(toCommitDate("")).toBeNull();
  expect(toCommitDate("soon")).toBeNull();
});
