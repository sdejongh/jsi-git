/**
 * The working tree of the fake repositories. The files that differ have a content in the last commit, in the
 * index and on disk, so that staging a few lines, discarding and committing do what they say.
 *
 * `repo.status` stays the list that other mocks read and change; this module keeps it in line with the
 * contents.
 */
import type { Commit } from "@/bindings/Commit";
import type { DiffHunk } from "@/bindings/DiffHunk";
import type { FileChange } from "@/bindings/FileChange";
import type { FileDiff } from "@/bindings/FileDiff";
import type { FileStatus } from "@/bindings/FileStatus";
import type { IgnoreExplanation } from "@/bindings/IgnoreExplanation";
import type { IndexFlags } from "@/bindings/IndexFlags";
import type { PartialChange } from "@/bindings/PartialChange";
import type { RepoId, StatusEntry } from "../types";
import { changed, mockError } from "./core";
import type { MockRepo } from "./data";
import {
  createDiff,
  createFileDiff,
  cssPatch,
  type DiffRequest,
  markdownPatch,
  parseHunks,
  rustPatch,
  svg,
} from "./diffs";
import { mockRepo } from "./handlers";

type Text = string | null;
interface Contents {
  head: Text;
  index: Text;
  worktree: Text;
}

interface IgnoreLine {
  source: string;
  line: number;
  pattern: string;
}

interface Tree {
  /** Null for a file whose lines are not simulated: an image, a submodule... */
  contents: Map<string, Contents | null>;
  flags: IndexFlags[];
  rules: IgnoreLine[];
  ignored: string[];
  /** Puts the repository back, by id of a restore point. */
  restores: Map<string, () => void>;
}

const trees = new WeakMap<MockRepo, Tree>();

/** Set `localStorage["mock.files"]` to a number to try a repository with that many changed files. */
function addManyFiles(repo: MockRepo): void {
  const count = Number(globalThis.localStorage?.getItem("mock.files") ?? 0);
  if (!count || repo.summary.name !== "harbor-api") return;
  for (let i = 0; i < count; i++) {
    const path = `packages/module-${String(i % 400).padStart(3, "0")}/src/part-${i % 7}/file-${i}.ts`;
    const worktree = i % 3 ? "modified" : "untracked";
    repo.status.push({
      path,
      origPath: null,
      index: null,
      worktree,
      conflicted: false,
      additions: 1,
      deletions: 0,
    });
  }
  repo.summary.changes = repo.status.length;
}

export function treeOf(repo: MockRepo): Tree {
  let tree = trees.get(repo);
  if (!tree) {
    const isApi = repo.summary.name === "harbor-api";
    tree = {
      contents: new Map(),
      flags: isApi ? [{ path: "config/local.toml", assumeUnchanged: false, skipWorktree: true }] : [],
      rules: [
        { source: ".gitignore", line: 1, pattern: "/target/" },
        { source: ".gitignore", line: 4, pattern: "*.log" },
        { source: ".git/info/exclude", line: 7, pattern: "/.env" },
      ],
      ignored: ["target/", "debug.log", ".env"],
      restores: new Map(),
    };
    trees.set(repo, tree);
    addManyFiles(repo);
  }
  return tree;
}

/* ---------------------------------------------------------------- contents */

const opaque = new Set(["public/logo.png", "scripts/deploy.sh", "vendor/charts", "fixtures/events.sql"]);

function patchFor(path: string): string {
  if (path.endsWith(".rs")) return rustPatch;
  if (path.endsWith(".css")) return cssPatch;
  if (path === "src/lib/currency.ts") {
    return '@@ -3,3 +3,3 @@\n export const symbols = {\n-  eur: "EUR",\n+  eur: "€",\n   usd: "$",';
  }
  if (path === "public/app.min.js") {
    const code = "function a(b,c){return b.map(d=>d*c)}var e=a([1,2,3],4);".repeat(120);
    return `@@ -1 +1 @@\n-${code}\n+${code.replace("4);", "8);")}`;
  }
  return markdownPatch;
}

/** Both sides of a patch as whole files. What the patch does not show is made up. */
function sidesOf(patch: string): { old: string; new: string } {
  const old: string[] = [];
  const next: string[] = [];
  let ended = true;
  for (const hunk of parseHunks(patch)) {
    while (old.length < hunk.oldStart - 1) {
      const filler = `    // line ${old.length + 1}`;
      old.push(filler);
      next.push(filler);
    }
    for (const line of hunk.lines) {
      const text = line.ending === "crLf" ? `${line.text}\r` : line.text;
      if (line.kind !== "added") old.push(text);
      if (line.kind !== "deleted") next.push(text);
      ended = line.ending !== "none";
    }
  }
  return { old: `${old.join("\n")}\n`, new: next.join("\n") + (ended ? "\n" : "") };
}

function createContents(entry: StatusEntry): Contents | null {
  const { path, index, worktree } = entry;
  if (entry.conflicted || opaque.has(path)) return null;
  const sides = path.endsWith(".svg") ? { old: "", new: `${svg("#0b6e7f", 40)}\n` } : sidesOf(patchFor(path));
  const head = index === "added" || (index === null && worktree === "untracked") ? null : sides.old;
  if (index !== null && worktree !== null) {
    // The first block is staged, the others are not.
    const [first] = diffTexts(head ?? "", sides.new);
    const part = first ? pick(head ?? "", [first], [{ hunk: 0 }], false) : sides.new;
    return { head, index: part, worktree: worktree === "deleted" ? null : sides.new };
  }
  const staged = index === "deleted" ? null : sides.new;
  if (index !== null) return { head, index: staged, worktree: staged };
  return { head, index: head, worktree: worktree === "deleted" ? null : sides.new };
}

function contentsOf(repo: MockRepo, entry: StatusEntry): Contents | null {
  const { contents } = treeOf(repo);
  let own = contents.get(entry.path);
  if (own === undefined) {
    own = createContents(entry);
    contents.set(entry.path, own);
  }
  return own;
}

/* -------------------------------------------------------------- differences */

const linesOf = (text: string) => {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  else lines[lines.length - 1] += "\0"; // No line break at the end: another line than with one.
  return lines;
};

/** The longest common subsequence, written as git does. Good enough for files of a few hundred lines. */
function diffTexts(before: string, after: string): DiffHunk[] {
  const a = before === "" ? [] : linesOf(before);
  const b = after === "" ? [] : linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const m = a.length - start - end;
  const n = b.length - start - end;
  const longest = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  const at = (i: number, j: number) => longest[i]?.[j] ?? 0;
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      const value =
        a[start + i] === b[start + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
      (longest[i] as Uint32Array)[j] = value;
    }
  }
  const ops: { sign: " " | "-" | "+"; text: string }[] = [];
  for (const text of a.slice(0, start)) ops.push({ sign: " ", text });
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && a[start + i] === b[start + j]) {
      ops.push({ sign: " ", text: a[start + i] as string });
      i++;
      j++;
    } else if (i < m && (j === n || at(i + 1, j) >= at(i, j + 1)))
      ops.push({ sign: "-", text: a[start + i++] as string });
    else ops.push({ sign: "+", text: b[start + j++] as string });
  }
  for (const text of a.slice(a.length - end)) ops.push({ sign: " ", text });

  const near = ops.map(() => false);
  ops.forEach(({ sign }, index) => {
    if (sign === " ") return;
    for (let k = Math.max(0, index - 3); k <= Math.min(ops.length - 1, index + 3); k++) near[k] = true;
  });
  let oldLine = 1;
  let newLine = 1;
  const patch: string[] = [];
  let lines: string[] = [];
  let from = { old: 1, new: 1 };
  const close = () => {
    if (lines.length === 0) return;
    const count = (sign: string) => lines.filter((line) => line[0] === " " || line[0] === sign).length;
    const [olds, news] = [count("-"), count("+")];
    patch.push(
      `@@ -${olds ? from.old : from.old - 1},${olds} +${news ? from.new : from.new - 1},${news} @@`,
      ...lines,
    );
    lines = [];
  };
  ops.forEach(({ sign, text }, index) => {
    if (near[index]) {
      if (lines.length === 0) from = { old: oldLine, new: newLine };
      lines.push(sign + text.replace("\0", ""));
      if (text.endsWith("\0")) lines.push("\\ No newline at end of file");
    } else close();
    if (sign !== "+") oldLine++;
    if (sign !== "-") newLine++;
  });
  close();
  return patch.length === 0 ? [] : parseHunks(patch.join("\n"));
}

/** `text` with the selected changes made, or taken back if `reverse`. */
function pick(
  text: string,
  hunks: readonly DiffHunk[],
  selection: PartialChange["hunks"],
  reverse: boolean,
): string {
  const lines = text === "" ? [] : text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const chosen = new Map(selection.map(({ hunk, lines }) => [hunk, lines && new Set(lines)]));
  const result: string[] = [];
  let position = 0;
  let isEnded = text === "" || text.endsWith("\n");
  const [gone, made] = reverse ? ["added", "deleted"] : ["deleted", "added"];
  hunks.forEach((hunk, h) => {
    const count = reverse ? hunk.newCount : hunk.oldCount;
    const start = (reverse ? hunk.newStart : hunk.oldStart) - (count === 0 ? 0 : 1);
    while (position < start) result.push(lines[position++] as string);
    hunk.lines.forEach((line, l) => {
      const isChosen = chosen.has(h) && (chosen.get(h)?.has(l) ?? true);
      const value = line.ending === "crLf" ? `${line.text}\r` : line.text;
      if (line.kind !== made) position++;
      if (line.kind === "context" || (line.kind === gone && !isChosen) || (line.kind === made && isChosen)) {
        result.push(value);
        isEnded = line.ending !== "none" || position < lines.length;
      }
    });
  });
  result.push(...lines.slice(position));
  return result.length === 0 ? "" : result.join("\n") + (isEnded ? "\n" : "");
}

const hash = (text: string) => {
  let value = 5381;
  for (let i = 0; i < text.length; i++) value = (Math.imul(value, 33) ^ text.charCodeAt(i)) >>> 0;
  return value.toString(16).padStart(8, "0");
};

const findEntry = (repo: MockRepo, path: string) => repo.status.find((entry) => entry.path === path);

export function worktreeDiff(repoId: RepoId, request: DiffRequest): FileDiff | null {
  const repo = mockRepo(repoId);
  const { path, target, options } = request;
  const entry = findEntry(repo, path);
  if (!entry) return null;
  const isStaged = target.type === "staged";
  const kind = isStaged ? entry.index : entry.worktree;
  if (kind === null && !entry.conflicted) return null;
  const own = contentsOf(repo, entry);
  if (!own) return createDiff(request);
  const [before, after] = isStaged ? [own.head, own.index] : [own.index, own.worktree];
  if (before === after) return null;
  const isRenamed = isStaged && entry.origPath !== null;
  const hunks = diffTexts(before ?? "", after ?? "");
  return createFileDiff(path, {
    originalPath: isRenamed ? entry.origPath : null,
    change: isRenamed ? "renamed" : before === null ? "added" : after === null ? "deleted" : "modified",
    oldMode: before === null ? null : "100644",
    newMode: after === null ? null : "100644",
    oldOid: before === null ? null : hash(before).repeat(5),
    content: { type: "text", hunks },
    fingerprint: `${hash(before ?? "\0")}${hash(after ?? "\0")}`,
    canSelectLines: (options?.whitespace ?? "show") === "show",
  });
}

/** What `diff --raw --numstat` says about each file. */
export function worktreeChanges(repoId: RepoId, target: "staged" | "unstaged"): FileChange[] {
  const repo = mockRepo(repoId);
  treeOf(repo);
  return repo.status.flatMap((entry) => {
    const kind = target === "staged" ? entry.index : entry.worktree;
    if (kind === null || kind === "untracked" || entry.conflicted) return [];
    const isLarge = repo.status.length > 1000;
    const diff = isLarge
      ? null
      : worktreeDiff(repoId, { target: { type: target }, path: entry.path, options: {} });
    const lines = diff?.content.type === "text" ? diff.content.hunks.flatMap((hunk) => hunk.lines) : null;
    const count = (kindOfLine: string) => lines?.filter((line) => line.kind === kindOfLine).length ?? null;
    return [
      {
        path: entry.path,
        originalPath: entry.origPath,
        change: kind,
        oldMode: diff?.oldMode ?? null,
        newMode: diff?.newMode ?? null,
        oldOid: null,
        newOid: null,
        additions: diff?.content.type === "unchanged" ? 0 : count("added"),
        deletions: diff?.content.type === "unchanged" ? 0 : count("deleted"),
        isSubmodule: diff?.content.type === "submodule",
      },
    ];
  });
}

/* ------------------------------------------------------------------- status */

export function statusFiles(repoId: RepoId, withIgnored = false): FileStatus[] {
  const repo = mockRepo(repoId);
  const { ignored, flags } = treeOf(repo);
  const empty = { originalPath: null, staged: null, unstaged: null, conflict: null, submodule: null };
  const hidden = new Set(flags.map((item) => item.path));
  const files = repo.status.flatMap((entry): FileStatus[] => {
    const { path, index, worktree } = entry;
    if (hidden.has(path)) return [];
    if (entry.conflicted) return [{ ...empty, path, kind: "conflicted", conflict: "bothModified" }];
    const untracked: FileStatus[] = worktree === "untracked" ? [{ ...empty, path, kind: "untracked" }] : [];
    if (index === null && worktree === "untracked") return untracked;
    const isSubmodule = path === "vendor/charts";
    return [
      {
        path,
        originalPath: entry.origPath,
        kind: "tracked",
        staged: index === "untracked" ? null : index,
        unstaged: worktree === "untracked" ? null : worktree,
        conflict: null,
        submodule: isSubmodule
          ? { commitChanged: true, hasModifiedFiles: true, hasUntrackedFiles: false }
          : null,
      },
      ...untracked,
    ];
  });
  const rank = { tracked: 0, conflicted: 1, untracked: 2, ignored: 3 };
  files.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.path < b.path ? -1 : 1));
  if (withIgnored) files.push(...ignored.map((path) => ({ ...empty, path, kind: "ignored" as const })));
  return files;
}

/** Tells the interface, after bringing the counters in line. */
export function sync(repoId: RepoId, ...scopes: Parameters<typeof changed>[1][]): void {
  const repo = mockRepo(repoId);
  repo.summary.changes = statusFiles(repoId).length;
  changed(repoId, "status", ...scopes);
}

/** The kinds of change, from the contents. */
function refresh(repo: MockRepo, entry: StatusEntry, own: Contents): void {
  const { head, index, worktree } = own;
  const isRenamed = entry.origPath !== null && index !== null;
  if (!isRenamed) entry.origPath = null;
  entry.index =
    head === index && !isRenamed
      ? null
      : isRenamed
        ? "renamed"
        : head === null
          ? "added"
          : index === null
            ? "deleted"
            : "modified";
  entry.worktree =
    index === worktree ? null : index === null ? "untracked" : worktree === null ? "deleted" : "modified";
  if (entry.index === null && entry.worktree === null) {
    repo.status.splice(repo.status.indexOf(entry), 1);
    treeOf(repo).contents.delete(entry.path);
  }
}

/** Remembers how things are, so that the undo of this session puts them back. */
export function restorePoint(repoId: RepoId, label: string): void {
  const repo = mockRepo(repoId);
  const tree = treeOf(repo);
  const id = `w-${Date.now()}-${tree.restores.size}`;
  tree.restores.set(id, capture(repo));
  repo.undo.unshift({ id, label, createdAt: new Date().toISOString() });
}

export function capture(repo: MockRepo): () => void {
  const tree = treeOf(repo);
  const saved = structuredClone({
    status: repo.status,
    summary: repo.summary,
    contents: tree.contents,
    flags: tree.flags,
    ignored: tree.ignored,
    rules: tree.rules,
  });
  const { commits } = repo;
  return () => {
    const { status, summary, ...rest } = structuredClone(saved);
    repo.status = status;
    Object.assign(repo.summary, summary);
    Object.assign(tree, rest);
    setCommits(repo, commits);
  };
}

/* -------------------------------------------------------------------- moves */

type MoveKind = "stage" | "unstage" | "discard" | "discardStaged";

/** Moves whole files. An unknown path is an error, as in git. */
export function movePaths(repoId: RepoId, kind: MoveKind, paths: readonly string[] | "all"): void {
  const repo = mockRepo(repoId);
  const wanted = paths === "all" ? null : new Set(paths);
  const entries = repo.status.filter((entry) => wanted === null || wanted.has(entry.path));
  const known = new Set(entries.flatMap((entry) => [entry.path, entry.origPath]));
  const missing = wanted && [...wanted].find((path) => !known.has(path));
  if (missing) {
    throw mockError("Unknown", `fatal: pathspec ':(literal)${missing}' did not match any files`);
  }
  for (const entry of entries) {
    if (entry.conflicted) {
      if (kind !== "stage") continue;
      Object.assign(entry, { conflicted: false, index: "modified", worktree: null });
      repo.summary.conflicts--;
      if (repo.summary.operation) repo.summary.operation.conflicts--;
      continue;
    }
    const own = contentsOf(repo, entry);
    if (!own) moveOpaque(repo, entry, kind);
    else {
      if (kind === "stage") own.index = own.worktree;
      if (kind === "unstage") unstage(repo, entry, own);
      if (kind === "discard") own.worktree = own.index;
      if (kind === "discardStaged") {
        entry.origPath = null;
        own.index = own.head;
        own.worktree = own.head;
      }
      refresh(repo, entry, own);
    }
  }
  sync(repoId);
}

function unstage(repo: MockRepo, entry: StatusEntry, own: Contents): void {
  if (entry.origPath !== null) {
    // The two halves of a rename come apart.
    const path = entry.origPath;
    repo.status.push({ ...entry, path, origPath: null, index: null, worktree: "deleted" });
    treeOf(repo).contents.set(path, { head: own.head, index: own.head, worktree: null });
    entry.origPath = null;
    own.head = null;
  }
  own.index = own.head;
}

function moveOpaque(repo: MockRepo, entry: StatusEntry, kind: MoveKind): void {
  const remove = () => repo.status.splice(repo.status.indexOf(entry), 1);
  if (kind === "stage") {
    if (entry.worktree === null) return;
    entry.index = entry.worktree === "untracked" ? "added" : entry.worktree;
    entry.worktree = null;
  } else if (kind === "unstage") {
    if (entry.index === null) return;
    entry.worktree = entry.index === "added" ? "untracked" : entry.index;
    entry.index = null;
  } else if (kind === "discardStaged" || entry.index === null) remove();
  else entry.worktree = null;
}

/** Moves lines, after checking that the difference shown is still the right one. */
export function moveLines(
  repoId: RepoId,
  kind: "stage" | "unstage" | "discard",
  change: PartialChange,
): void {
  const repo = mockRepo(repoId);
  const target = { type: kind === "unstage" ? ("staged" as const) : ("unstaged" as const) };
  const diff = worktreeDiff(repoId, { target, path: change.path, options: change.options ?? {} });
  if (!diff || diff.fingerprint !== change.fingerprint) {
    throw mockError("staleDiff", "The file changed since its differences were displayed.");
  }
  const entry = findEntry(repo, change.path) as StatusEntry;
  const own = contentsOf(repo, entry);
  if (!own || diff.content.type !== "text") {
    throw mockError("unsupported", "Git cannot separate the lines of this change.");
  }
  const { hunks } = diff.content;
  const everything = change.hunks.length === hunks.length && change.hunks.every((hunk) => !hunk.lines);
  if (kind === "stage") {
    own.index = everything ? own.worktree : pick(own.index ?? "", hunks, change.hunks, false);
  } else if (kind === "unstage") {
    own.index = everything ? own.head : pick(own.index ?? "", hunks, change.hunks, true);
  } else {
    own.worktree = everything ? own.index : pick(own.worktree ?? "", hunks, change.hunks, true);
  }
  refresh(repo, entry, own);
  sync(repoId);
}

/** For tests and demos: somebody edits the file in another program. */
export function editFile(repoId: RepoId, path: string, edit: (text: string) => string): void {
  const repo = mockRepo(repoId);
  const entry = findEntry(repo, path);
  const own = entry && contentsOf(repo, entry);
  if (!own) return;
  own.worktree = edit(own.worktree ?? "");
  refresh(repo, entry, own);
  sync(repoId);
}

/* ------------------------------------------------------------------ commits */

/** The list is replaced and not changed, because lookups are remembered for each list. */
export function setCommits(repo: MockRepo, commits: Commit[]): void {
  Object.defineProperty(repo, "commits", { value: commits, configurable: true, writable: true });
}

/** What is staged becomes part of the last commit. Returns the files, as the commit shows them. */
export function takeStaged(repoId: RepoId): { files: FileChange[]; hunks: Map<string, DiffHunk[]> } {
  const repo = mockRepo(repoId);
  const files = worktreeChanges(repoId, "staged");
  const hunks = new Map<string, DiffHunk[]>();
  for (const { path } of files) {
    const diff = worktreeDiff(repoId, { target: { type: "staged" }, path, options: {} });
    if (diff?.content.type === "text") hunks.set(path, diff.content.hunks);
    const entry = findEntry(repo, path) as StatusEntry;
    const own = contentsOf(repo, entry);
    entry.origPath = null;
    if (own) {
      own.head = own.index;
      refresh(repo, entry, own);
    } else {
      entry.index = null;
      if (entry.worktree === null) repo.status.splice(repo.status.indexOf(entry), 1);
    }
  }
  return { files, hunks };
}

/* ------------------------------------------------------------ ignore rules */

function matches({ pattern }: IgnoreLine, path: string): boolean {
  if (pattern.startsWith("*.")) return path.endsWith(pattern.slice(1));
  const rooted = pattern.replace(/^\//, "");
  if (rooted.endsWith("/")) return path.startsWith(rooted) || path === rooted.slice(0, -1);
  return pattern.startsWith("/") ? path === rooted : path.split("/").includes(rooted);
}

export function explain(repoId: RepoId, path: string): IgnoreExplanation {
  const repo = mockRepo(repoId);
  const { rules } = treeOf(repo);
  const entry = findEntry(repo, path);
  const isTracked = entry !== undefined && !(entry.index === null && entry.worktree === "untracked");
  const rule = rules.findLast((item) => matches(item, path)) ?? null;
  return { path, ignored: rule !== null && !isTracked, rule };
}

export function addRule(repoId: RepoId, source: string, pattern: string): boolean {
  const repo = mockRepo(repoId);
  const tree = treeOf(repo);
  if (tree.rules.some((rule) => rule.source === source && rule.pattern === pattern)) return false;
  const rule = { source, line: tree.rules.length + 2, pattern };
  tree.rules.push(rule);
  const isHidden = (entry: StatusEntry) =>
    entry.index === null && entry.worktree === "untracked" && matches(rule, entry.path);
  tree.ignored.push(...repo.status.filter(isHidden).map((entry) => entry.path));
  repo.status = repo.status.filter((entry) => !isHidden(entry));
  if (source.endsWith(".gitignore") && !findEntry(repo, source)) {
    repo.status.push({
      path: source,
      origPath: null,
      index: null,
      worktree: "modified",
      conflicted: false,
      additions: 1,
      deletions: 0,
    });
    const before = "/target/\n*.log\n";
    tree.contents.set(source, { head: before, index: before, worktree: `${before}${pattern}\n` });
  }
  sync(repoId);
  return true;
}

/* -------------------------------------------------------------- other files */

export function renameEntry(repoId: RepoId, from: string, to: string): void {
  const repo = mockRepo(repoId);
  const { contents } = treeOf(repo);
  const entry = findEntry(repo, from);
  if (findEntry(repo, to)) throw mockError("alreadyExists", `fatal: destination exists, source=${from}`);
  if (!entry || (entry.index === null && entry.worktree === "untracked")) {
    throw mockError("pathNotFound", `fatal: not under version control, source=${from}, destination=${to}`);
  }
  const own = contentsOf(repo, entry);
  contents.delete(from);
  contents.set(to, own);
  entry.path = to;
  if (entry.index !== "added") {
    entry.origPath ??= from;
    entry.index = "renamed";
  }
  sync(repoId);
}

export function removeEntry(repoId: RepoId, path: string, keepFiles: boolean): void {
  const repo = mockRepo(repoId);
  const entry = findEntry(repo, path);
  if (!entry) throw mockError("pathNotFound", `fatal: pathspec '${path}' did not match any files`);
  const own = contentsOf(repo, entry);
  if (!own) entry.index = "deleted";
  else {
    own.index = null;
    if (!keepFiles) own.worktree = null;
    refresh(repo, entry, own);
  }
  sync(repoId);
}
