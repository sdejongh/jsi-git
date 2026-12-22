import { expect, it, vi } from "vitest";
import { toSegments } from "./segments";
import { SyntaxHighlighter } from "./syntax";

const pieces = (text: string, options: Parameters<typeof toSegments>[1]) =>
  toSegments(text, options).map(({ text: piece, className, changed, kind }) =>
    [piece, className, changed && "changed", kind !== "text" && kind].filter(Boolean).join(" "),
  );

it("combines colours, changed words and whitespace", () => {
  const tokens = [{ start: 0, end: 3, className: "k" }];
  expect(pieces("let a", { tokens, changed: [{ start: 2, end: 5 }] })).toEqual([
    "le k",
    "t k changed",
    " a changed",
  ]);
  expect(pieces("\ta  b", { showWhitespace: true })).toEqual(["\t tab", "a", "   space", "b"]);
  expect(pieces("", {})).toEqual([]);
  expect(pieces("  ab", { splitAt: 2 })).toEqual(["  ", "ab"]);
});

it("always shows characters that hide or reorder code", () => {
  expect(pieces("a\u202eb\u200b", {})).toEqual(["a", "\u202e invisible", "b", "\u200b invisible"]);
  // Needed by some scripts and emoji.
  expect(pieces("👩\u200d💻\tx", {})).toEqual(["👩\u200d💻\tx"]);
});

it("keeps the text whole, whatever the ranges", () => {
  const text = "const a\u0000 = 'é👍';\t";
  const tokens = [
    { start: 0, end: 5, className: "x" },
    { start: 10, end: 90, className: "y" },
  ];
  const segments = toSegments(text, { tokens, changed: [{ start: 3, end: 12 }], showWhitespace: true });
  expect(segments.map((segment) => segment.text).join("")).toBe(text);
});

it("colours the lines of a block, in the background when it is long", async () => {
  const { rustLanguage } = await import("@codemirror/lang-rust");
  const syntax = new SyntaxHighlighter(rustLanguage.parser);
  const lines = ["/* first", "second */ let a = 1;"];
  expect(syntax.tokens("h0new", () => lines, 0)).toBeUndefined();
  // Time stands still, however slow this machine is.
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  syntax.start();
  clock.mockRestore();
  expect(syntax.tokens("h0new", () => lines, 0)).toEqual([{ start: 0, end: 8, className: "tok-comment" }]);
  expect(syntax.tokens("h0new", () => lines, 1)).toContainEqual({
    start: 10,
    end: 13,
    className: "tok-keyword",
  });

  const long = Array.from({ length: 20_000 }, (_, i) => `let a${i} = ${i};`);
  expect(syntax.tokens("h1new", () => long, 0)).toBeUndefined();
  const version = syntax.version();
  await new Promise<void>((resolve) => {
    syntax.subscribe(resolve);
    syntax.start();
    expect(syntax.version()).toBe(version);
  });
  expect(syntax.tokens("h1new", () => long, 19_999)?.[0]).toMatchObject({ className: "tok-keyword" });
});
