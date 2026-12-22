import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mockCommands } from "@/ipc/mock";
import shell from "@/locales/en/shell.json";

/**
 * The interface and the backend are only joined at run time, by names. These tests compare both sources:
 * every command called must be registered, with the same arguments and the same result.
 */

/** Called by views that are ahead of the backend. Remove a name once its command is registered. */
const pending: string[] = [];

interface Parameter {
  name: string;
  optional: boolean;
}
interface Command {
  parameters: Parameter[];
  result: string;
}

const camel = (name: string) => name.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());

/** Cuts at the commas that are not inside brackets. */
function split(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if ("([{<".includes(char)) depth++;
    // The ">" of an arrow closes nothing.
    else if (")]}".includes(char) || (char === ">" && text[i - 1] !== "=")) depth--;
    else if (char === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  return [...parts, text.slice(start)].map((part) => part.trim()).filter(Boolean);
}

/** The text between a bracket and the one that closes it. */
function inside(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text[i] as string;
    if ("([{<".includes(char)) depth++;
    if (")]}".includes(char) || (char === ">" && !"-=".includes(text[i - 1] as string))) depth--;
    if (depth === 0) return text.slice(open + 1, i);
  }
  throw new Error("Unbalanced brackets");
}

/** `Vec<Option<RepoId>>` is `(RepoId | null)[]`. */
function toTypeScript(rust: string): string {
  const [, name = "", inner] = /^([\w:]+)(?:<(.*)>)?$/s.exec(rust.trim()) ?? [];
  const of = () => toTypeScript(inner ?? "");
  if (rust.trim() === "()") return "void";
  if (name === "Vec") return `${of()}[]`;
  if (name === "Option") return `${of()} | null`;
  if (["String", "PathBuf"].includes(name)) return "string";
  if (name === "bool") return "boolean";
  if (/^[ui](\d+|size)$/.test(name)) return "number";
  const type = name.split("::").at(-1) ?? name;
  return inner ? `${type}<${of()}>` : type;
}

function registeredCommands(): Map<string, Command> {
  const list = readFileSync("src-tauri/src/lib.rs", "utf8");
  const at = list.indexOf("generate_handler![");
  const names = split(inside(list, list.indexOf("[", at)).replace(/\/\/.*$/gm, "")).map(
    (path) => path.split("::").at(-1) as string,
  );
  const functions = new Map<string, Command>();
  for (const file of globSync("src-tauri/src/commands/**/*.rs")) {
    const source = readFileSync(file, "utf8").replace(/\/\/.*$/gm, "");
    for (const match of source.matchAll(
      /#\[tauri::command[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*pub (?:async )?fn (\w+)/g,
    )) {
      const start = source.indexOf("(", match.index + match[0].length);
      const inputs = inside(source, start);
      const [, output = "()"] = /^\s*->\s*([^{]+)/.exec(source.slice(start + inputs.length + 2)) ?? [];
      const result = /^AppResult<(.*)>$/s.exec(output.trim())?.[1] ?? output;
      const parameters = split(inputs).flatMap((input) => {
        const [name = "", type = ""] = input.split(/:(?!:)(.*)/s).map((part) => part.trim());
        // Given by Tauri, not by the caller.
        if (/^(tauri::)?(State|AppHandle|Window|WebviewWindow)\b/.test(type)) return [];
        return [{ name: camel(name), optional: type.startsWith("Option<") }];
      });
      functions.set(match[1] as string, { parameters, result: toTypeScript(result) });
    }
  }
  return new Map(
    names.map((name) => {
      const command = functions.get(name);
      if (!command) throw new Error(`${name} is registered, but its function was not found`);
      return [name, command];
    }),
  );
}

interface Call {
  file: string;
  command: string;
  args: string[];
  result: string;
}

function calls(): Call[] {
  return globSync("src/**/*.{ts,tsx}", { exclude: ["src/**/*.test.*", "src/ipc/client.ts"] }).flatMap(
    (file) => {
      const source = readFileSync(file, "utf8");
      return [...source.matchAll(/\bcall(?=<|\(")/g)].map((match) => {
        const start = match.index + "call".length;
        const result = source[start] === "<" ? inside(source, start) : "unknown";
        const [name = "", args = "{}"] = split(
          inside(source, source[start] === "<" ? start + result.length + 2 : start),
        );
        return {
          file,
          command: name.replaceAll('"', ""),
          args: split(args.slice(1, -1)).map((arg) =>
            arg.startsWith("...") ? arg : (arg.split(":")[0] as string),
          ),
          result: result.replace(/\s+/g, " "),
        };
      });
    },
  );
}

/** The names of the restore points, which the interface translates. */
function undoNames(): string[] {
  const names = new Set<string>();
  for (const file of globSync("src-tauri/src/commands/**/*.rs")) {
    const source = readFileSync(file, "utf8").replace(/\/\/.*$/gm, "");
    // Several files have a helper that makes the request from the name.
    const helpers = [...source.matchAll(/\bfn (\w+)\([^{;]*->[^{;]*SnapshotRequest/g)].map(
      (match) => match[1],
    );
    const makers = new RegExp(
      `(?<!fn )\\b(?:SnapshotRequest::\\w+|${helpers.join("|") || "none"})(?=\\()`,
      "g",
    );
    for (const match of source.matchAll(makers)) {
      const args = split(inside(source, match.index + match[0].length));
      for (const arg of args) if (/^"[a-z][A-Za-z]*"$/.test(arg)) names.add(arg.slice(1, -1));
    }
  }
  return [...names].sort();
}

describe("contract with the backend", () => {
  const registered = registeredCommands();
  const made = calls();

  it("finds both sides", () => {
    expect(registered.size).toBeGreaterThan(80);
    expect(made.length).toBeGreaterThan(40);
    expect(registered.get("branch_switch")).toEqual({
      parameters: [
        { name: "repoId", optional: false },
        { name: "target", optional: false },
        { name: "changes", optional: true },
        { name: "opId", optional: true },
      ],
      result: "SwitchOutcome",
    });
  });

  it("calls registered commands, with their arguments and their results", () => {
    const problems = made.flatMap(({ file, command, args, result }) => {
      const at = `${file}: ${command}`;
      const target = registered.get(command);
      if (!target) return pending.includes(command) ? [] : [`${at} is not registered`];
      const known = target.parameters.map(({ name }) => name);
      return [
        ...args.filter((arg) => !known.includes(arg)).map((arg) => `${at} has no argument "${arg}"`),
        ...target.parameters
          .filter(({ name, optional }) => !optional && !args.includes(name))
          .map(({ name }) => `${at} needs the argument "${name}"`),
        ...(result === target.result ? [] : [`${at} gives ${target.result}, not ${result}`]),
      ];
    });
    expect(problems).toEqual([]);
  });

  it("has a mock of registered commands only", async () => {
    const unknown = (await mockCommands()).filter((name) => !registered.has(name) && !pending.includes(name));
    expect(unknown).toEqual([]);
  });

  it("has a mock for every command the interface calls", async () => {
    const mocked = await mockCommands();
    expect([...new Set(made.map(({ command }) => command))].filter((name) => !mocked.includes(name))).toEqual(
      [],
    );
  });

  it("translates the name of every operation that can be undone", () => {
    const names = undoNames();
    expect(names).toEqual(
      expect.arrayContaining(["mergeAbort", "notesSet", "pull", "stashPop", "svnRebase"]),
    );
    expect(names.filter((name) => !(name in shell.undo.operations))).toEqual([]);
  });

  it("does not keep a command pending once it is registered", () => {
    expect(pending.filter((name) => registered.has(name))).toEqual([]);
  });
});
