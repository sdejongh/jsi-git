import type { AmOutcome } from "@/bindings/AmOutcome";
import type { ConflictDetail } from "@/bindings/ConflictDetail";
import type { ConflictRegion } from "@/bindings/ConflictRegion";
import type { ConflictSide } from "@/bindings/ConflictSide";
import type { ContinueOptions } from "@/bindings/ContinueOptions";
import type { MergeTools } from "@/bindings/MergeTools";
import type { OperationResult } from "@/bindings/OperationResult";
import type { RebaseCommit } from "@/bindings/RebaseCommit";
import type { RebaseState } from "@/bindings/RebaseState";
import type { RegionChoice } from "@/bindings/RegionChoice";
import type { RepoPath } from "@/bindings/RepoPath";
import {
  changed,
  logCommand,
  type MockHandlers,
  mockError,
  mockRepo,
  pause,
  playProgress,
  undoEntry,
  updateSummary,
} from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import type { FileStatus, Operation, OperationKind, RepoId, RepoSummary } from "@/ipc/types";
import {
  billing,
  conflictsIn,
  everyKind,
  type Fixture,
  shaders,
  shadersLater,
  stashed,
  writeRegions,
} from "./mockData";
import { choiceText, compose, findMarkers, type TextContent, toPieces } from "./model/regions";

interface Entry extends Fixture {
  /** Grows with each change, as the hash of the real one changes. */
  revision: number;
}

interface State {
  open: Map<RepoPath, Entry>;
  /** What the operation left, to bring conflicts back. */
  initial: Map<RepoPath, Fixture>;
  /** The files of the repository when last seen. */
  files: FileStatus[];
  rerere: { isEnabled: boolean; autoUpdate: boolean; forgotten: Set<RepoPath> };
}

/** Attached to the repository, so that resetting the mock backend resets this too. */
const states = new WeakMap<MockRepo, State>();

const fixtures: Record<string, () => Fixture[]> = {
  "harbor-web": billing,
  wayfinder: everyKind,
  lume: shaders,
  "field-notes": stashed,
};

function stateOf(repoId: RepoId): State {
  const repo = mockRepo(repoId);
  let state = states.get(repo);
  if (!state) {
    state = {
      open: new Map(),
      initial: new Map(),
      files: repo.files,
      rerere: { isEnabled: true, autoUpdate: false, forgotten: new Set() },
    };
    states.set(repo, state);
    if (repo.summary.conflicts > 0) load(state, fixtures[repo.repo.name]?.() ?? []);
  }
  // Another list means that another operation started since, or was undone.
  if (state.files !== repo.files) {
    state.files = repo.files;
    const paths = repo.files.filter((file) => file.conflict !== null).map((file) => file.path);
    if (state.open.size === 0 && paths.length > 0) load(state, conflictsIn(paths));
  }
  return state;
}

function load(state: State, files: Fixture[]): void {
  state.open = new Map(files.map((item) => [item.file.path, { ...structuredClone(item), revision: 0 }]));
  state.initial = new Map(files.map((item) => [item.file.path, item]));
}

const unmerged = () =>
  mockError("unmergedFiles", "error: Committing is not possible because you have unmerged files.");

function entryOf(repoId: RepoId, path: RepoPath): Entry {
  const entry = stateOf(repoId).open.get(path);
  if (!entry) throw mockError("invalidInput", `${path} is not in conflict`);
  return entry;
}

const fingerprintOf = (entry: Entry) => `${entry.file.path}@${entry.revision}`;

function textOf(repoId: RepoId, path: RepoPath, fingerprint: string): { entry: Entry; content: TextContent } {
  const entry = entryOf(repoId, path);
  if (fingerprint !== fingerprintOf(entry))
    throw mockError("staleDiff", "The file changed since it was read.");
  if (entry.content.type !== "text") throw mockError("invalidInput", `${path} is not a text file`);
  return { entry, content: entry.content };
}

/** Brings the status and the counters in line with the files that are left. */
function sync(repoId: RepoId, resolved: readonly RepoPath[] = [], deleted: readonly RepoPath[] = []): void {
  const repo = mockRepo(repoId);
  const { open } = stateOf(repoId);
  const others = repo.files
    .filter((item) => !open.has(item.path))
    .map((item): FileStatus => {
      if (!resolved.includes(item.path)) return item;
      const staged = deleted.includes(item.path) ? "deleted" : "modified";
      return { ...item, kind: "tracked", conflict: null, staged };
    });
  const conflicts = [...open.values()].map(
    ({ file }): FileStatus => ({
      path: file.path,
      originalPath: null,
      kind: "conflicted",
      staged: null,
      unstaged: null,
      conflict: file.kind,
      submodule: null,
    }),
  );
  repo.files = [...conflicts, ...others];
  updateSummary(repoId, { conflicts: open.size, changes: repo.files.length }, "status", "operation");
}

function settle(repoId: RepoId, paths: RepoPath[], side?: ConflictSide): void {
  const { open } = stateOf(repoId);
  const deleted = side === undefined ? [] : paths.filter((path) => !open.get(path)?.file[side]);
  for (const path of paths) open.delete(path);
  const detail = paths.length === 1 ? (paths[0] ?? null) : null;
  mockRepo(repoId).undo.unshift(undoEntry("conflictResolve", detail));
  sync(repoId, paths, deleted);
}

/** Reads markers again, as git-core does, after a file was saved half resolved. */
function readRegions(text: string, before: readonly ConflictRegion[]): ConflictRegion[] {
  const known = before.filter((region) => region.type === "conflict");
  const regions: ConflictRegion[] = [];
  let kept = "";
  let part: "ours" | "base" | "theirs" | null = null;
  let found = { ours: "", base: "", theirs: "" };
  for (const line of text.split(/(?<=\n)/)) {
    if (line.startsWith("<<<<<<< ")) {
      regions.push({ type: "text", text: kept });
      [kept, part, found] = ["", "ours", { ours: "", base: "", theirs: "" }];
    } else if (part && line.startsWith("|||||||")) part = "base";
    else if (part && line.startsWith("=======")) part = "theirs";
    else if (part && line.startsWith(">>>>>>> ")) {
      const same = known.find((region) => region.ours === found.ours && region.theirs === found.theirs);
      regions.push({
        type: "conflict",
        ours: found.ours,
        theirs: found.theirs,
        base: same?.base ?? null,
        oursLabel: same?.oursLabel ?? "HEAD",
        theirsLabel: line.slice(8).trim(),
      });
      part = null;
    } else if (part) found[part] += line;
    else kept += line;
  }
  regions.push({ type: "text", text: kept });
  return regions.filter((region) => region.type === "conflict" || region.text !== "");
}

function rewrite(entry: Entry, content: TextContent, worktree: string): void {
  entry.content = { ...content, worktree, regions: readRegions(worktree, content.regions) };
  entry.revision++;
}

/* ------------------------------------------------------------- operations */

const currentOf = (repo: MockRepo): Operation | undefined => repo.summary.operations[0];

function rebaseStateOf(repoId: RepoId): RebaseState | null {
  const repo = mockRepo(repoId);
  const operation = currentOf(repo);
  if (operation?.kind !== "rebase") return null;
  const step = operation.step ?? 1;
  const total = operation.total ?? 1;
  const rows = repo.commits.filter((row) => row.parents.length === 1).slice(0, total);
  const messages = ["perf: compute waves on the GPU", "feat: sunrise colours"];
  const commits = rows.map((row, i): RebaseCommit => {
    const subject = i === 2 ? messages[0] : i === 5 ? messages[1] : undefined;
    const message = subject ?? row.subject;
    return { commit: { ...row, subject: message, refs: [] }, message };
  });
  const steps = rows.map((row) => ({ type: "pick" as const, commit: row.oid }));
  return {
    branch: operation.branch,
    onto: operation.onto,
    originalHead: repo.summary.branch.oid,
    reason: "conflicts",
    conflicts: [...stateOf(repoId).open.keys()],
    commit: rows[step - 1]?.oid ?? null,
    message: commits[step - 1]?.message ?? null,
    done: steps.slice(0, step),
    todo: steps.slice(step),
    commits,
    canEditTodo: true,
  };
}

const gitNames: Record<OperationKind, string> = {
  merge: "merge",
  rebase: "rebase",
  cherryPick: "cherry-pick",
  revert: "revert",
  applyMailbox: "am",
  bisect: "bisect",
};

const domains: Record<OperationKind, string> = {
  merge: "merge",
  rebase: "rebase",
  cherryPick: "pick",
  revert: "pick",
  applyMailbox: "am",
  bisect: "bisect",
};

function finish(repoId: RepoId, undo: string | null, branch: Partial<RepoSummary["branch"]> = {}): void {
  const repo = mockRepo(repoId);
  // The end of a rebase puts HEAD back on the branch.
  const name = currentOf(repo)?.branch ?? repo.summary.branch.name;
  load(stateOf(repoId), []);
  repo.files = repo.files.filter((item) => item.kind === "untracked");
  if (undo) repo.undo.unshift(undoEntry(undo, null));
  updateSummary(
    repoId,
    { operations: [], conflicts: 0, changes: repo.files.length, branch: { ...branch, name } },
    "status",
    "operation",
    "refs",
  );
}

/** Goes on, and stops once more in the rebase, to show what a second stop looks like. */
async function advance(repoId: RepoId, action: "continue" | "skip"): Promise<OperationResult> {
  const repo = mockRepo(repoId);
  const { summary } = repo;
  const operation = currentOf(repo);
  if (!operation) throw mockError("invalidInput", "No operation in progress");
  if (action === "continue" && summary.conflicts > 0) throw unmerged();
  await pause(300);
  logCommand(repoId, [gitNames[operation.kind], `--${action}`], { durationMs: 180 });
  if (operation.kind === "rebase" && (operation.step ?? 1) < 6) {
    operation.step = 6;
    const files = shadersLater();
    repo.files = [];
    load(stateOf(repoId), files);
    sync(repoId);
    changed(repoId, "refs");
    const conflicts = files.map((item) => item.file.path);
    const commit = rebaseStateOf(repoId)?.commit ?? null;
    return {
      outcome: { type: "stopped", reason: "conflicts", commit, conflicts },
      output: "",
      autostashConflict: false,
    };
  }
  finish(
    repoId,
    `${domains[operation.kind]}Continue`,
    operation.kind === "merge" ? { ahead: summary.branch.ahead + 1 } : {},
  );
  return {
    outcome: { type: "completed", head: summary.branch.oid ?? "" },
    output: "",
    autostashConflict: false,
  };
}

const forward =
  (action: "continue" | "skip") =>
  ({ repoId }: { repoId: RepoId; options?: ContinueOptions }) =>
    advance(repoId, action);

const forwardPatches =
  (action: "continue" | "skip") =>
  async ({ repoId }: { repoId: RepoId }): Promise<AmOutcome> => {
    await advance(repoId, action);
    return { type: "completed" };
  };

const leave =
  (action: "abort" | "quit") =>
  async ({ repoId }: { repoId: RepoId }) => {
    const operation = currentOf(mockRepo(repoId));
    if (!operation) return;
    await pause(200);
    logCommand(repoId, [gitNames[operation.kind], `--${action}`], { durationMs: 70 });
    finish(repoId, action === "abort" ? `${domains[operation.kind]}Abort` : null);
  };

const tools: MergeTools = {
  configured: "meld",
  tools: [
    { name: "kdiff3", description: "Use KDiff3 (requires a graphical session)", isInstalled: true },
    { name: "meld", description: "Use Meld (requires a graphical session)", isInstalled: true },
    { name: "p4merge", description: "Use HelixCore P4Merge", isInstalled: false },
  ],
};

export const mockHandlers: MockHandlers = {
  conflict_list: ({ repoId }: { repoId: RepoId }) =>
    [...stateOf(repoId).open.values()].map((entry) => entry.file).sort((a, b) => (a.path < b.path ? -1 : 1)),
  conflict_read: ({ repoId, path }: { repoId: RepoId; path: RepoPath }): ConflictDetail => {
    const entry = entryOf(repoId, path);
    return { file: entry.file, content: entry.content, fingerprint: fingerprintOf(entry) };
  },
  conflict_read_version: ({ repoId, path, side }: { repoId: RepoId; path: RepoPath; side: ConflictSide }) => {
    const { file, images } = entryOf(repoId, path);
    if (!file[side]) return null;
    const bytes = side === "base" ? "" : (images?.[side] ?? "");
    return Array.from(atob(bytes), (character) => character.charCodeAt(0));
  },
  conflict_resolve_with_side: async ({
    repoId,
    paths,
    side,
  }: {
    repoId: RepoId;
    paths: RepoPath[];
    side: ConflictSide;
  }) => {
    for (const path of paths) entryOf(repoId, path);
    await pause(120);
    logCommand(repoId, ["checkout", `--${side}`, "--", ...paths], { durationMs: 12 });
    settle(repoId, paths, side);
  },
  conflict_resolve_regions: ({
    repoId,
    path,
    fingerprint,
    choices,
  }: {
    repoId: RepoId;
    path: RepoPath;
    fingerprint: string;
    choices: RegionChoice[];
  }): number => {
    const { entry, content } = textOf(repoId, path, fingerprint);
    const pieces = toPieces(content.regions);
    if (choices.length !== pieces.conflicts.length)
      throw mockError("invalidInput", "Wrong number of choices");
    const isBaseMissing = choices.some(
      (choice, i) => choice.type === "base" && pieces.conflicts[i]?.base === null,
    );
    if (isBaseMissing) throw mockError("invalidInput", "This conflict has no base");
    if (compose(pieces, choices) !== null) {
      settle(repoId, [path]);
      return 0;
    }
    let index = 0;
    const regions = content.regions.map((region): ConflictRegion => {
      if (region.type === "text") return region;
      const text = choiceText(region, choices[index++] ?? { type: "unresolved" });
      return text === null ? region : { type: "text", text };
    });
    rewrite(entry, content, writeRegions(regions));
    sync(repoId);
    return choices.filter((choice) => choice.type === "unresolved").length;
  },
  conflict_resolve_with_text: ({
    repoId,
    path,
    fingerprint,
    text,
    resolved,
  }: {
    repoId: RepoId;
    path: RepoPath;
    fingerprint: string;
    text: string;
    resolved: boolean;
  }) => {
    const { entry, content } = textOf(repoId, path, fingerprint);
    if (resolved) return settle(repoId, [path]);
    rewrite(entry, content, text);
    sync(repoId);
  },
  conflict_mark_resolved: ({
    repoId,
    paths,
    allowMarkers,
  }: {
    repoId: RepoId;
    paths: RepoPath[];
    allowMarkers: boolean;
  }) => {
    const hasMarkers = paths.some((path) => {
      const { content } = entryOf(repoId, path);
      return content.type === "text" && findMarkers(content.worktree ?? "").length > 0;
    });
    if (hasMarkers && !allowMarkers) throw unmerged();
    settle(repoId, paths);
  },
  conflict_restore: async ({ repoId, paths }: { repoId: RepoId; paths: RepoPath[] }) => {
    const { open, initial } = stateOf(repoId);
    await pause(120);
    logCommand(repoId, ["checkout", "--merge", "--", ...paths], { durationMs: 14 });
    for (const path of paths) {
      const fixture = initial.get(path);
      if (!fixture) throw mockError("invalidInput", `${path} was not in conflict`);
      open.set(path, { ...structuredClone(fixture), revision: (open.get(path)?.revision ?? 0) + 1 });
    }
    sync(repoId);
  },

  conflict_merge_tools: () => tools,
  conflict_run_merge_tool: async ({
    repoId,
    path,
    opId,
  }: {
    repoId: RepoId;
    path: RepoPath;
    opId: string;
  }) => {
    await playProgress(opId, repoId, ["Waiting"], 6000);
    settle(repoId, [path]);
    return true;
  },
  conflict_rerere_status: ({ repoId }: { repoId: RepoId }) => {
    const { open, rerere } = stateOf(repoId);
    const recording = [...open.values()]
      .filter(({ content }) => content.type === "text" && content.regions.length > 1)
      .map(({ file }) => file.path)
      .filter((path) => !rerere.forgotten.has(path));
    const { isEnabled, autoUpdate } = rerere;
    return { isEnabled, autoUpdate, recording: isEnabled ? recording : [] };
  },
  conflict_set_rerere_enabled: ({
    repoId,
    enabled,
    autoUpdate,
  }: {
    repoId: RepoId;
    enabled: boolean;
    autoUpdate: boolean;
  }) => {
    Object.assign(stateOf(repoId).rerere, { isEnabled: enabled, autoUpdate });
    changed(repoId, "config", "status");
  },
  conflict_forget_resolutions: ({ repoId, paths }: { repoId: RepoId; paths: RepoPath[] }) => {
    for (const path of paths) stateOf(repoId).rerere.forgotten.add(path);
    changed(repoId, "status");
  },

  operation_list: ({ repoId }: { repoId: RepoId }) => mockRepo(repoId).summary.operations,
  rebase_state: ({ repoId }: { repoId: RepoId }) => rebaseStateOf(repoId),
  commit_prepared_message: ({ repoId }: { repoId: RepoId }) => {
    const { summary, branches } = mockRepo(repoId);
    const operation = summary.operations[0];
    if (operation?.kind !== "merge") return null;
    const source = branches.local.find(({ tip }) => tip.oid === operation.commits[0])?.name;
    return { message: `Merge branch '${source}' into ${summary.branch.name}`, source: "merge" };
  },
  merge_continue: forward("continue"),
  merge_abort: leave("abort"),
  merge_quit: leave("quit"),
  rebase_continue: forward("continue"),
  rebase_skip: forward("skip"),
  rebase_abort: leave("abort"),
  rebase_quit: leave("quit"),
  pick_continue: forward("continue"),
  pick_skip: forward("skip"),
  pick_abort: leave("abort"),
  pick_quit: leave("quit"),
  am_continue: forwardPatches("continue"),
  am_skip: forwardPatches("skip"),
  am_abort: leave("abort"),
  am_quit: leave("quit"),

  undo_restore: async ({ repoId }: { repoId: RepoId }) => {
    await pause(200);
    finish(repoId, "undo");
  },
};
