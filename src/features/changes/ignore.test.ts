import { expect, it } from "vitest";
import { extensionOf, ignoreFileFor, patternFor } from "./ignore";

it("reads the extension of files only", () => {
  expect(extensionOf("data/cities.tar.gz")).toBe("gz");
  for (const path of ["Makefile", ".env", "folder.d/", "end."]) expect(extensionOf(path), path).toBeNull();
});

it("writes rules that only match what was chosen", () => {
  expect(patternFor("logs/app.log", "file", "shared")).toBe("/logs/app.log");
  expect(patternFor("logs/app.log", "extension", "shared")).toBe("*.log");
  expect(patternFor("logs/app.log", "folder", "exclude")).toBe("/logs/");
  expect(patternFor("build/", "folder", "shared")).toBe("/build/");
});

it("writes rules relative to the folder of the .gitignore", () => {
  expect(patternFor("web/logs/app.log", "file", "folder")).toBe("/app.log");
  expect(ignoreFileFor("web/logs/app.log", "folder")).toEqual({ type: "gitignore", directory: "web/logs" });
  expect(patternFor("web/dist/", "folder", "folder")).toBe("/dist/");
  expect(ignoreFileFor("web/dist/", "folder")).toEqual({ type: "gitignore", directory: "web" });
});

it("does not tie a rule for every repository to a folder of this one", () => {
  expect(patternFor("web/.idea/", "folder", "global")).toBe(".idea/");
  expect(patternFor("web/notes.txt", "file", "global")).toBe("notes.txt");
});

it("escapes the special characters of names", () => {
  expect(patternFor("[draft]*.md", "file", "shared")).toBe("/\\[draft]\\*.md");
  expect(patternFor("end  ", "file", "shared")).toBe("/end\\ \\ ");
  expect(patternFor("two\nlines", "file", "shared")).toBe("/two?lines");
  expect(patternFor("#note", "file", "global")).toBe("\\#note");
  expect(patternFor("!note", "file", "global")).toBe("\\!note");
});
