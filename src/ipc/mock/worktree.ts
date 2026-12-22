/**
 * The working tree of the fake repositories. The files that differ have a content in the last commit, in the
 * index and on disk, so that staging a few lines, discarding and committing do what they say.
 *
 * `repo.files` stays the list that other mocks read and change; this module keeps it in line with the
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
import type { RepoId, Scope } from "../types";
import { mockError } from "./core";
import { type MockRepo, noChange, type Restore, undoEntry, untracked } from "./data";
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
import { mockRepo, updateSummary } from "./handlers";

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
}

const trees = new WeakMap<MockRepo, Tree>();

/** Set `localStorage["mock.files"]` to a number to try a repository with that many changed files. */
function addManyFiles(repo: MockRepo): void {
  const count = Number(globalThis.localStorage?.getItem("mock.files") ?? 0);
  if (!count || repo.repo.name !== "harbor-api") return;
  for (let i = 0; i < count; i++) {
    const path = `packages/module-${String(i % 400).padStart(3, "0")}/src/part-${i % 7}/file-${i}.ts`;
    repo.files.push(i % 3 ? { ...noChange, path, unstaged: "modified" } : untracked(path));
  }
  repo.summary.changes = repo.files.length;
}

export function treeOf(repo: MockRepo): Tree {
  let tree = trees.get(repo);
  if (!tree) {
    const isApi = repo.repo.name === "harbor-api";
    tree = {
      contents: new Map(),
      flags: isApi ? [{ path: "config/local.toml", assumeUnchanged: false, skipWorktree: true }] : [],
      rules: [
        { source: ".gitignore", line: 1, pattern: "/target/" },
        { source: ".gitignore", line: 4, pattern: "*.log" },
        { source: ".git/info/exclude", line: 7, pattern: "/.env" },
      ],
      ignored: ["target/", "debug.log", ".env"],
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

function createContents(file: FileStatus): Contents | null {
  const { path, staged, unstaged } = file;
  if (file.kind === "conflicted" || opaque.has(path)) return null;
  const sides = path.endsWith(".svg") ? { old: "", new: `${svg("#0b6e7f", 40)}\n` } : sidesOf(patchFor(path));
  const head = staged === "added" || file.kind === "untracked" ? null : sides.old;
  const worktree = (unstaged ?? staged) === "deleted" ? null : sides.new;
  if (staged === null) return { head, index: head, worktree };
  if (unstaged === null) return { head, index: worktree, worktree };
  // The first block is staged, the others are not.
  const [first] = diffTexts(head ?? "", sides.new);
  return { head, index: first ? pick(head ?? "", [first], [{ hunk: 0 }], false) : sides.new, worktree };
}

function contentsOf(repo: MockRepo, file: FileStatus): Contents | null {
  const { contents } = treeOf(repo);
  let own = contents.get(file.path);
  if (own === undefined) {
    own = createContents(file);
    contents.set(file.path, own);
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

/** A file taken out of the index and kept on disk is there twice: deleted, then untracked. */
const findFile = (repo: MockRepo, path: string) => repo.files.find((file) => file.path === path);
const replaceFile = (repo: MockRepo, path: string, ...next: FileStatus[]) => {
  const index = repo.files.findIndex((file) => file.path === path);
  const others = repo.files.filter((file) => file.path !== path);
  others.splice(index === -1 ? others.length : index, 0, ...next);
  repo.files = others;
};

export function worktreeDiff(repoId: RepoId, request: DiffRequest): FileDiff | null {
  const repo = mockRepo(repoId);
  const { path, target, options } = request;
  const isStaged = target.type === "staged";
  const file = repo.files.find(
    (item) =>
      item.path === path &&
      (item.kind === "conflicted" ||
        (isStaged ? item.staged !== null : item.unstaged !== null || item.kind === "untracked")),
  );
  if (!file) return null;
  const own = contentsOf(repo, file);
  if (!own) return createDiff(request);
  const [before, after] = isStaged ? [own.head, own.index] : [own.index, own.worktree];
  if (before === after) return null;
  const isRenamed = isStaged && file.originalPath !== null;
  const hunks = diffTexts(before ?? "", after ?? "");
  return createFileDiff(path, {
    originalPath: isRenamed ? file.originalPath : null,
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
  const isLarge = repo.files.length > 1000;
  return repo.files.flatMap((file) => {
    const change = file[target];
    if (change === null) return [];
    const diff = isLarge
      ? null
      : worktreeDiff(repoId, { target: { type: target }, path: file.path, options: {} });
    const lines = diff?.content.type === "text" ? diff.content.hunks.flatMap((hunk) => hunk.lines) : null;
    const count = (kindOfLine: string) => lines?.filter((line) => line.kind === kindOfLine).length ?? null;
    return [
      {
        path: file.path,
        originalPath: file.originalPath,
        change,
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
  const hidden = new Set(flags.map((item) => item.path));
  const rank = { tracked: 0, conflicted: 1, untracked: 2, ignored: 3 };
  const files = repo.files
    .filter((file) => !hidden.has(file.path))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || (a.path < b.path ? -1 : 1));
  if (withIgnored) files.push(...ignored.map((path) => ({ ...noChange, path, kind: "ignored" as const })));
  return files;
}

/** Tells the interface, after bringing the counters in line. */
export function sync(repoId: RepoId, ...scopes: Scope[]): void {
  const files = statusFiles(repoId);
  const conflicts = files.filter((file) => file.kind === "conflicted").length;
  updateSummary(repoId, { changes: files.length, conflicts }, "status", ...scopes);
}

/** The kinds of change, from the contents. */
function refresh(repo: MockRepo, path: string, own: Contents, origin: string | null = null): void {
  const { head, index, worktree } = own;
  const originalPath = index === null ? null : origin;
  const staged =
    originalPath !== null
      ? "renamed"
      : head === index
        ? null
        : head === null
          ? "added"
          : index === null
            ? "deleted"
            : "modified";
  const unstaged = index === null || index === worktree ? null : worktree === null ? "deleted" : "modified";
  const files: FileStatus[] = [];
  if (staged !== null || unstaged !== null) files.push({ ...noChange, path, originalPath, staged, unstaged });
  if (index === null && worktree !== null) files.push(untracked(path));
  replaceFile(repo, path, ...files);
  if (files.length === 0) treeOf(repo).contents.delete(path);
}

/** Remembers how things are, so that the undo of this session puts them back. */
export function restorePoint(repoId: RepoId, operation: string, detail: string | null = null): void {
  const repo = mockRepo(repoId);
  const moves = ["commit", "amend", "merge", "rebase", "pull"].includes(operation);
  const changedRefs = moves ? [`refs/heads/${repo.summary.branch.name}`] : [];
  const entry = { ...undoEntry(operation, detail), changedRefs };
  repo.restores.set(entry.id, capture(repo));
  repo.undo.unshift(entry);
  repo.redo.length = 0;
}

function capture(repo: MockRepo): Restore {
  const tree = treeOf(repo);
  const saved = structuredClone({
    files: repo.files,
    summary: repo.summary,
    branches: repo.branches,
    tags: repo.tags,
    stashes: repo.stashes,
    tree,
  });
  const { commits } = repo;
  return () => {
    const back = capture(repo);
    repo.files = saved.files;
    repo.tags = saved.tags;
    repo.stashes = saved.stashes;
    Object.assign(repo.summary, saved.summary);
    Object.assign(repo.branches, saved.branches);
    Object.assign(tree, saved.tree);
    setCommits(repo, commits);
    return back;
  };
}

/* -------------------------------------------------------------------- moves */

type MoveKind = "stage" | "unstage" | "discard" | "discardStaged";

/** Moves whole files. An unknown path is an error, as in git. */
export function movePaths(repoId: RepoId, kind: MoveKind, paths: readonly string[] | "all"): void {
  const repo = mockRepo(repoId);
  const wanted = paths === "all" ? null : new Set(paths);
  const files = repo.files.filter((file) => wanted === null || wanted.has(file.path));
  const known = new Set(files.flatMap((file) => [file.path, file.originalPath]));
  const missing = wanted && [...wanted].find((path) => !known.has(path));
  if (missing) {
    throw mockError("unknown", `fatal: pathspec ':(literal)${missing}' did not match any files`);
  }
  for (const file of new Map(files.map((item) => [item.path, item])).values()) {
    if (file.kind === "conflicted") {
      if (kind === "stage")
        replaceFile(repo, file.path, { ...noChange, path: file.path, staged: "modified" });
      continue;
    }
    const own = contentsOf(repo, file);
    if (!own) moveOpaque(repo, file, kind);
    else {
      let origin = file.originalPath;
      if (kind === "stage") own.index = own.worktree;
      if (kind === "discard") own.worktree = own.index;
      if (kind === "unstage") {
        if (origin !== null) separateRename(repo, origin, own);
        origin = null;
        own.index = own.head;
      }
      if (kind === "discardStaged") {
        origin = null;
        own.index = own.head;
        own.worktree = own.head;
      }
      refresh(repo, file.path, own, origin);
    }
  }
  sync(repoId);
}

/** The two halves of a rename come apart. */
function separateRename(repo: MockRepo, origin: string, own: Contents): void {
  const contents = { head: own.head, index: own.head, worktree: null };
  treeOf(repo).contents.set(origin, contents);
  refresh(repo, origin, contents);
  own.head = null;
}

function moveOpaque(repo: MockRepo, file: FileStatus, kind: MoveKind): void {
  const { path, staged, unstaged } = file;
  const isNew = file.kind === "untracked";
  const replace = (...next: FileStatus[]) => replaceFile(repo, path, ...next);
  if (kind === "stage") {
    replace({ ...file, kind: "tracked", staged: isNew ? "added" : (unstaged ?? staged), unstaged: null });
  } else if (kind === "unstage") {
    if (staged === null) return;
    replace(staged === "added" ? untracked(path) : { ...file, staged: null, unstaged: unstaged ?? staged });
  } else if (kind === "discardStaged" || staged === null) replace();
  else replace({ ...file, unstaged: null });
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
  const file = findFile(repo, change.path) as FileStatus;
  const own = contentsOf(repo, file);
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
  refresh(repo, file.path, own, file.originalPath);
  sync(repoId);
}

/** For tests and demos: somebody edits the file in another program. */
export function editFile(repoId: RepoId, path: string, edit: (text: string) => string): void {
  const repo = mockRepo(repoId);
  const file = findFile(repo, path);
  const own = file && contentsOf(repo, file);
  if (!own) return;
  own.worktree = edit(own.worktree ?? "");
  refresh(repo, path, own, file.originalPath);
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
    const file = findFile(repo, path) as FileStatus;
    const own = contentsOf(repo, file);
    if (own) {
      own.head = own.index;
      refresh(repo, path, own);
    } else if (file.unstaged === null) replaceFile(repo, path);
    else replaceFile(repo, path, { ...file, staged: null, originalPath: null });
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
  const isTracked = (findFile(repo, path)?.kind ?? "untracked") !== "untracked";
  const rule = rules.findLast((item) => matches(item, path)) ?? null;
  return { path, ignored: rule !== null && !isTracked, rule };
}

export function addRule(repoId: RepoId, source: string, pattern: string): boolean {
  const repo = mockRepo(repoId);
  const tree = treeOf(repo);
  if (tree.rules.some((rule) => rule.source === source && rule.pattern === pattern)) return false;
  const rule = { source, line: tree.rules.length + 2, pattern };
  tree.rules.push(rule);
  const isHidden = (file: FileStatus) => file.kind === "untracked" && matches(rule, file.path);
  tree.ignored.push(...repo.files.filter(isHidden).map((file) => file.path));
  repo.files = repo.files.filter((file) => !isHidden(file));
  if (source.endsWith(".gitignore") && !findFile(repo, source)) {
    repo.files.push({ ...noChange, path: source, unstaged: "modified" });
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
  const file = findFile(repo, from);
  if (findFile(repo, to)) throw mockError("alreadyExists", `fatal: destination exists, source=${from}`);
  if (!file || file.kind === "untracked") {
    throw mockError("pathNotFound", `fatal: not under version control, source=${from}, destination=${to}`);
  }
  const own = contentsOf(repo, file);
  contents.delete(from);
  contents.set(to, own);
  const isNew = file.staged === "added";
  replaceFile(repo, from, {
    ...file,
    path: to,
    ...(!isNew && { staged: "renamed", originalPath: file.originalPath ?? from }),
  });
  sync(repoId);
}

export function removeEntry(repoId: RepoId, path: string, keepFiles: boolean): void {
  const repo = mockRepo(repoId);
  const file = findFile(repo, path);
  if (!file) throw mockError("pathNotFound", `fatal: pathspec '${path}' did not match any files`);
  const own = contentsOf(repo, file);
  if (!own) replaceFile(repo, path, { ...file, staged: "deleted", unstaged: null });
  else {
    own.index = null;
    if (!keepFiles) own.worktree = null;
    refresh(repo, path, own);
  }
  sync(repoId);
}
