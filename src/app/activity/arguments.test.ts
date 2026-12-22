import { expect, it } from "vitest";
import { joinWords, splitArguments, splitWords } from "./arguments";

it("cuts a command line like a shell, without interpreting it", () => {
  expect(splitArguments("git log  -1 --format=%h")).toEqual(["log", "-1", "--format=%h"]);
  expect(splitArguments(`commit -m "it's \\"done\\"" -m ''`)).toEqual([
    "commit",
    "-m",
    `it's "done"`,
    "-m",
    "",
  ]);
  expect(splitArguments("add mes\\ notes.md *.md $(id)")).toEqual(["add", "mes notes.md", "*.md", "$(id)"]);
  expect(splitArguments("add C:\\work\\a.txt")).toEqual(["add", "C:\\work\\a.txt"]);
  expect(splitArguments("commit -m 'open")).toBeNull();
  expect(splitArguments("  ")).toEqual([]);
});

it("gives back the words it showed", () => {
  const words = ["-n", "My editor", "", "--dir={path}", 'a "b" c', "it's", "C:\\Tools\\x", "C:\\My Tools\\"];
  expect(splitWords(joinWords(words))).toEqual(words);
  expect(splitWords("git -n")).toEqual(["git", "-n"]);
});
