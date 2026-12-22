/**
 * Syntax colours for differences, with the Lezer grammars of CodeMirror.
 *
 * Shiki was the alternative. Its TextMate grammars are a little more precise, and on this repository's own
 * code its JavaScript engine is about as fast (roughly 1.5 µs per character for both; its WebAssembly engine
 * was slower). Lezer was preferred because:
 * - the project already uses CodeMirror, so the viewer and the editors share grammars and colours;
 * - parsing can stop and resume, so a large file never blocks the interface, and the tree can then be read
 *   line by line, for the rows on screen only;
 * - it recovers from errors, which matters here: a hunk is a fragment of a file, not a valid program;
 * - it gives class names, coloured by the tokens of the current mode and theme. Shiki writes the colours of
 *   its own themes, which would have to be rewritten six times to keep the contrast rules.
 *
 * The list of languages is loaded with the first difference, and each grammar when a file needs it. All of
 * them are part of the application: nothing is fetched from the network.
 */
import type { Parser, PartialParse, Tree } from "@lezer/common";
import { highlightTree, tagHighlighter, tags } from "@lezer/highlight";
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Token } from "./segments";

/** Longer differences stay without colours: parsing them would take seconds of processor time. */
export const MAX_SYNTAX_LENGTH = 600_000;
/** Minified code: colours would not help to read it, and it is slow to parse. */
const MAX_LINE_LENGTH = 10_000;
/** Work done before the first paint, so that a small difference never appears without its colours. */
const FIRST_SLICE_MS = 12;
/** Work done at a time afterwards, below the length of a frame. */
const SLICE_MS = 6;

/** The same colours for the code editors. */
export const highlighter = tagHighlighter([
  { tag: tags.comment, class: "tok-comment" },
  { tag: [tags.keyword, tags.self, tags.tagName, tags.operatorKeyword], class: "tok-keyword" },
  {
    tag: [tags.string, tags.regexp, tags.character, tags.attributeValue, tags.monospace],
    class: "tok-string",
  },
  { tag: [tags.escape, tags.special(tags.string), tags.url, tags.link], class: "tok-number" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.unit, tags.color], class: "tok-number" },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName, tags.labelName],
    class: "tok-function",
  },
  { tag: [tags.typeName, tags.className, tags.namespace], class: "tok-type" },
  { tag: [tags.propertyName, tags.attributeName], class: "tok-property" },
  { tag: [tags.meta, tags.annotation, tags.processingInstruction], class: "tok-meta" },
  { tag: tags.heading, class: "tok-heading tok-keyword" },
  { tag: tags.strong, class: "tok-heading" },
]);

/** Files known by another name than their extension says. */
const aliases: [RegExp, string][] = [
  [/^(Cargo|poetry|uv)\.lock$/, "x.toml"],
  [/^\.(babelrc|eslintrc|prettierrc)$|\.(jsonc|json5|webmanifest)$/, "x.json"],
  [/^\.(bash\w*|zsh\w*|profile|envrc)$/, "x.sh"],
  [/^(composer|package-lock|Pipfile)\.lock$/, "x.json"],
  [/\.svg$/, "x.xml"],
];

const parsers = new Map<string, Parser | null>();

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

async function loadParser(name: string): Promise<Parser | null> {
  const { LanguageDescription } = await import("@codemirror/language");
  const { languages } = await import("@codemirror/language-data");
  const known = aliases.find(([pattern]) => pattern.test(name))?.[1] ?? name;
  const description = LanguageDescription.matchFilename(languages, known);
  return description ? (await description.load()).language.parser : null;
}

/** The grammar for a file, or null while it loads, if there is none, or if `path` is null. */
function useParser(path: string | null): Parser | null {
  const name = path === null ? null : fileName(path);
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (name === null || parsers.has(name)) return;
    let active = true;
    loadParser(name)
      .catch(() => null)
      .then((parser) => {
        parsers.set(name, parser);
        if (active) setLoaded((count) => count + 1);
      });
    return () => {
      active = false;
    };
  }, [name]);
  return name === null ? null : (parsers.get(name) ?? null);
}

interface Block {
  text: string;
  /** Position of each line in `text`. */
  starts: number[];
  parse: PartialParse | null;
  tree: Tree | null;
  /** Lines already read from the tree. */
  tokens: (Token[] | undefined)[];
}

/** Colours blocks of consecutive lines, on demand and in small slices of time. */
export class SyntaxHighlighter {
  readonly #parser: Parser;
  readonly #blocks = new Map<string, Block | null>();
  readonly #listeners = new Set<() => void>();
  #queue: Block[] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  #hasStarted = false;
  #version = 0;

  constructor(parser: Parser) {
    this.#parser = parser;
  }

  /**
   * The colours of a line, or undefined if they are not known yet: the listeners are called when they are.
   * `key` identifies the block that `lines` returns.
   */
  tokens(key: string, lines: () => readonly string[], line: number): readonly Token[] | undefined {
    let block = this.#blocks.get(key);
    if (block === undefined) {
      block = this.#createBlock(lines());
      this.#blocks.set(key, block);
      if (block) this.#queue.push(block);
    }
    if (!block?.tree) return undefined;
    const known = block.tokens[line];
    if (known) return known;
    const start = block.starts[line];
    if (start === undefined) return undefined;
    const end = (block.starts[line + 1] ?? block.text.length + 1) - 1;
    const tokens: Token[] = [];
    highlightTree(
      block.tree,
      highlighter,
      (from, to, className) => {
        const token = { start: Math.max(from, start) - start, end: Math.min(to, end) - start, className };
        if (token.end > token.start) tokens.push(token);
      },
      start,
      end,
    );
    block.tokens[line] = tokens;
    return tokens;
  }

  #createBlock(lines: readonly string[]): Block | null {
    if (lines.some((line) => line.length > MAX_LINE_LENGTH)) return null;
    const starts: number[] = [];
    let length = 0;
    for (const line of lines) {
      starts.push(length);
      length += line.length + 1;
    }
    return { text: lines.join("\n"), starts, parse: null, tree: null, tokens: [] };
  }

  /** Works on what was asked for: at once the first time, then only in the background. */
  start(): void {
    if (this.#hasStarted) this.#continue();
    else this.#run(FIRST_SLICE_MS);
    this.#hasStarted = true;
  }

  #continue(): void {
    if (this.#queue.length > 0) this.#timer ??= setTimeout(() => this.#run(SLICE_MS), 0);
  }

  #run(budget: number): void {
    this.#timer = undefined;
    const deadline = performance.now() + budget;
    let finished = false;
    while (this.#queue.length > 0 && performance.now() < deadline) {
      // The last one first: it is on screen, while the others may have been scrolled past.
      const block = this.#queue.at(-1) as Block;
      block.parse ??= this.#parser.startParse(block.text);
      while (!block.tree && performance.now() < deadline) block.tree = block.parse.advance();
      if (!block.tree) break;
      block.parse = null;
      this.#queue.pop();
      finished = true;
    }
    this.#continue();
    if (finished) {
      this.#version++;
      for (const listener of this.#listeners) listener();
    }
  }

  /** Stops the work in the background. */
  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  readonly version = () => this.#version;
}

const noSubscription = () => () => {};
const noVersion = () => 0;

/**
 * Colours for the code of `path`; null when there are none. `source` is what the blocks are made from: another
 * one starts over.
 */
export function useSyntax(path: string | null, source: unknown): SyntaxHighlighter | null {
  const parser = useParser(path);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new source needs new blocks
  const syntax = useMemo(() => (parser ? new SyntaxHighlighter(parser) : null), [parser, source]);
  useSyncExternalStore(syntax?.subscribe ?? noSubscription, syntax?.version ?? noVersion);
  // Without dependencies: each rendering may have asked for new blocks.
  useLayoutEffect(() => syntax?.start());
  useEffect(() => () => syntax?.stop(), [syntax]);
  return syntax;
}
