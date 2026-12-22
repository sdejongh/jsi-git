import type { AuthorStatistics } from "@/bindings/AuthorStatistics";
import type { BranchComparison } from "@/bindings/BranchComparison";
import type { Commit } from "@/bindings/Commit";
import type { CommitDetail } from "@/bindings/CommitDetail";
import type { CommitSignature } from "@/bindings/CommitSignature";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileChange } from "@/bindings/FileChange";
import type { FileDiff } from "@/bindings/FileDiff";
import type { FileHistoryOptions } from "@/bindings/FileHistoryOptions";
import type { FileHistoryPage } from "@/bindings/FileHistoryPage";
import type { HistoryPage } from "@/bindings/HistoryPage";
import type { LineRange } from "@/bindings/LineRange";
import type { LineRevision } from "@/bindings/LineRevision";
import type { LogCursor } from "@/bindings/LogCursor";
import type { LogFilter } from "@/bindings/LogFilter";

import type { LogQuery } from "@/bindings/LogQuery";
import type { ShortlogOptions } from "@/bindings/ShortlogOptions";
import { logCommand, type MockHandlers, mockError, mockRepo } from "@/ipc/mock";
import type { DiffRequest } from "@/ipc/mock/diffs";
import { bodyOf, filesOf, hunksOf, isMade, looseCommits, pushGraph, seedOf } from "@/ipc/mock/history";
import { worktreeChanges, worktreeDiff } from "@/ipc/mock/worktree";
import type { RepoId } from "@/ipc/types";
import { keepsGraph } from "./query";

const short = (oid: string) => oid.slice(0, 8);

/** Lookups made once for each list of commits. */
const indexes = new WeakMap<readonly Commit[], Map<string, Commit>>();
function byOid(repoId: RepoId): Map<string, Commit> {
  const { commits } = mockRepo(repoId);
  let index = indexes.get(commits);
  if (!index) {
    index = new Map(commits.map((commit) => [commit.oid, commit]));
    indexes.set(commits, index);
  }
  return index;
}

/** A small part of `gitrevisions(7)`: ids, ref names, HEAD, `~n` and `^`. */
function resolve(repoId: RepoId, revision: string): Commit {
  const repo = mockRepo(repoId);
  const match = /^(.*?)(?:~(\d+)|(\^))?$/.exec(revision.trim());
  const [, base = "", steps, caret] = match ?? [];
  const index = byOid(repoId);
  // A stash is a commit too, although no ref of the history leads to it.
  const stash = repo.stashes.find((item) => item.oid === base);
  if (stash) {
    const parent = index.get(stash.base) as Commit;
    return { ...parent, oid: stash.oid, parents: [stash.base], subject: stash.message, refs: [] };
  }
  let commit = index.get(base) ?? looseCommits.get(base);
  if (!commit && isMade(base)) {
    return { ...(repo.commits[0] as Commit), oid: base, parents: [], refs: [] };
  }
  commit ??=
    base === "HEAD" || base === "@"
      ? repo.commits.find((item) => item.refs.some((ref) => ref.isHead))
      : repo.commits.find((item) => item.refs.some((ref) => ref.name === base || ref.fullName === base));
  const { local, remote } = repo.branches;
  const branch =
    local.find((item) => item.name === base || item.fullName === base) ??
    remote.find((item) => `${item.remote}/${item.name}` === base || item.fullName === base);
  if (!commit && branch) commit = index.get(branch.tip.oid);
  if (!commit && /^[0-9a-f]{4,}$/i.test(base)) {
    commit = repo.commits.find((item) => item.oid.startsWith(base.toLowerCase()));
  }
  for (let i = Number(steps ?? (caret ? 1 : 0)); commit && i > 0; i--)
    commit = index.get(commit.parents[0] ?? "") ?? looseCommits.get(commit.parents[0] ?? "");
  if (!commit) {
    throw mockError("revisionNotFound", `fatal: ambiguous argument '${revision}': unknown revision`);
  }
  return commit;
}

function reachable(repoId: RepoId, tips: readonly Commit[], firstParent = false): Set<string> {
  const index = byOid(repoId);
  // Tips that are stashes are not in the index: their parents are.
  const extra = new Map(tips.map((commit) => [commit.oid, commit]));
  const seen = new Set<string>();
  const queue = tips.map((commit) => commit.oid);
  while (queue.length > 0) {
    const oid = queue.pop() as string;
    if (seen.has(oid)) continue;
    seen.add(oid);
    const parents = (index.get(oid) ?? extra.get(oid) ?? looseCommits.get(oid))?.parents ?? [];
    queue.push(...(firstParent ? parents.slice(0, 1) : parents));
  }
  return seen;
}

function matcher(filter: LogFilter): (commit: Commit) => boolean {
  const fold = (text: string) => (filter.caseSensitive ? text : text.toLocaleLowerCase());
  const has = (haystack: string, needle: string) =>
    filter.regex
      ? new RegExp(needle, filter.caseSensitive ? "" : "i").test(haystack)
      : fold(haystack).includes(fold(needle));
  return (commit) => {
    const { author, committer } = commit;
    if (filter.author && !has(`${author.name} <${author.email}>`, filter.author)) return false;
    if (filter.committer && !has(`${committer.name} <${committer.email}>`, filter.committer)) return false;
    if (filter.message && !has(`${commit.subject}\n${bodyOf(commit)}`, filter.message)) return false;
    if (filter.since !== undefined && committer.time < filter.since) return false;
    if (filter.until !== undefined && committer.time > filter.until) return false;
    if (filter.merges !== undefined && commit.parents.length > 1 !== filter.merges) return false;
    if (filter.paths?.length) {
      const files = filesOf(commit.oid);
      const paths = filter.paths;
      if (!files.some((file) => paths.some((p) => file.path === p || file.path.startsWith(`${p}/`))))
        return false;
    }
    // The fake has no file contents: the text is looked for in the subject and the paths.
    if (filter.content) {
      const text = `${commit.subject} ${filesOf(commit.oid)
        .map((file) => file.path)
        .join(" ")}`;
      if (!fold(text).includes(fold(filter.content.text))) return false;
    }
    return true;
  };
}

const selections = new WeakMap<readonly Commit[], { key: string; list: Commit[] }>();

/** The commits a query lists, before they are cut into pages. */
function select(repoId: RepoId, query: LogQuery): Commit[] {
  const { commits } = mockRepo(repoId);
  const key = JSON.stringify([query.scope, query.filter]);
  const cached = selections.get(commits);
  if (cached?.key === key) return cached.list;
  const scope = query.scope ?? { type: "all" };
  const filter = query.filter ?? {};
  let list = commits;
  if (scope.type !== "all" || filter.firstParent) {
    const tips =
      scope.type === "revisions"
        ? scope.include.map((revision) => resolve(repoId, revision))
        : scope.type === "head"
          ? [resolve(repoId, "HEAD")]
          : commits.filter((commit) => commit.refs.length > 0);
    const excluded =
      scope.type === "revisions"
        ? reachable(
            repoId,
            scope.exclude.map((revision) => resolve(repoId, revision)),
          )
        : new Set<string>();
    const included = reachable(repoId, tips, filter.firstParent);
    list = commits.filter((commit) => included.has(commit.oid) && !excluded.has(commit.oid));
  }
  if (Object.keys(filter).length > 0) list = list.filter(matcher(filter));
  selections.set(commits, { key, list });
  return list;
}

function logPage({
  repoId,
  query,
  cursor,
  limit,
}: {
  repoId: RepoId;
  query: LogQuery;
  cursor: string | null;
  limit: number;
}): HistoryPage {
  const list = select(repoId, query);
  const next: LogCursor = cursor
    ? JSON.parse(cursor)
    : { include: [], exclude: [], skip: 0, graph: { lanes: [], nextColor: 0 } };
  const commits = list.slice(next.skip, next.skip + limit);
  logCommand(
    repoId,
    ["log", "--topo-order", "-z", `--max-count=${limit + 1}`, `--skip=${next.skip}`, "--stdin"],
    { durationMs: 38, isInternal: true },
  );
  const graph = keepsGraph(query.filter ?? {});
  const rows = commits.map((commit) => ({
    commit,
    graph: graph
      ? pushGraph(
          next.graph,
          commit.oid,
          query.filter?.firstParent ? commit.parents.slice(0, 1) : commit.parents,
        )
      : null,
  }));
  next.skip += commits.length;
  return { rows, next: next.skip < list.length ? JSON.stringify(next) : null };
}

function detail(repoId: RepoId, revision: string): CommitDetail {
  const commit = resolve(repoId, revision);
  const body = bodyOf(commit);
  return { commit, body, trailers: body.includes("Refs:") ? [{ key: "Refs", value: "HRB-214" }] : [] };
}

function targetFiles(repoId: RepoId, target: DiffTarget): FileChange[] {
  if (target.type === "commit") return filesOf(resolve(repoId, target.revision).oid);
  if (target.type === "staged" || target.type === "unstaged") return worktreeChanges(repoId, target.type);
  if (target.type !== "revisions") return [];
  const from = resolve(repoId, target.from);
  const to = resolve(repoId, target.to);
  const files = new Map(filesOf(from.oid).map((file) => [file.path, file]));
  for (const file of filesOf(to.oid)) files.set(file.path, file);
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function fileDiff({ repoId, ...request }: { repoId: RepoId } & DiffRequest): FileDiff | null {
  const { target, path } = request;
  if (target.type !== "commit" && target.type !== "revisions") {
    logCommand(repoId, ["diff", ...(target.type === "staged" ? ["--cached"] : []), "--", path], {
      durationMs: 11,
      isInternal: true,
    });
    return worktreeDiff(repoId, request);
  }
  const file = targetFiles(repoId, target).find((item) => item.path === path);
  if (!file) return null;
  const revision = target.type === "commit" ? target.revision : target.to;
  return {
    ...file,
    content: file.additions === null ? { type: "binary" } : { type: "text", hunks: hunksOf(revision, path) },
    fingerprint: short(revision),
    canSelectLines: false,
  };
}

/** Commits that changed a path, newest first. Looks at 20,000 commits at most. */
function touching(repoId: RepoId, path: string, from: string | undefined): Commit[] {
  const start = from ? resolve(repoId, from) : undefined;
  const { commits } = mockRepo(repoId);
  const found: Commit[] = [];
  for (let i = start ? commits.indexOf(start) : 0; i < commits.length && i < 20_000; i++) {
    const commit = commits[i] as Commit;
    if (commit.parents.length < 2 && filesOf(commit.oid).some((file) => file.path === path))
      found.push(commit);
  }
  return found;
}

function fileHistory({
  repoId,
  path,
  options,
}: {
  repoId: RepoId;
  path: string;
  options: FileHistoryOptions;
}): FileHistoryPage {
  const found = touching(repoId, path, options.revision);
  const skip = options.skip ?? 0;
  const limit = options.limit ?? 200;
  logCommand(repoId, ["log", "--follow", "--name-status", "-z", "--", path], {
    durationMs: 61,
    isInternal: true,
  });
  // The file is said to have had another name before its fifth change from the top.
  const renamedAt = 4;
  const previous = path.replace(/([^/]+)$/, "old_$1");
  const entries = found.slice(skip, skip + limit).map((commit, offset) => {
    const index = skip + offset;
    return {
      commit,
      path: index > renamedAt ? previous : path,
      originalPath: index === renamedAt ? previous : null,
      change:
        index === renamedAt
          ? ("renamed" as const)
          : index === found.length - 1
            ? ("added" as const)
            : ("modified" as const),
    };
  });
  return { entries, hasMore: found.length > skip + limit };
}

function lineHistory({
  repoId,
  path,
  range,
  revision,
}: {
  repoId: RepoId;
  path: string;
  range: LineRange;
  revision: string | null;
}): LineRevision[] {
  if (range.type === "lines" && (range.start === 0 || range.end < range.start)) {
    throw mockError("invalidInput", "invalid range of lines");
  }
  const start = range.type === "lines" ? range.start : 12;
  return touching(repoId, path, revision ?? undefined)
    .filter((_, i) => i % 2 === 0)
    .slice(0, 12)
    .map((commit) => ({ commit, path, originalPath: null, hunks: hunksOf(commit.oid, path, start) }));
}

function signature(repoId: RepoId, revision: string): CommitSignature {
  const { oid, author } = resolve(repoId, revision);
  const roll = seedOf(oid) % 20;
  const status =
    roll === 0
      ? "bad"
      : roll < 7
        ? "good"
        : roll < 9
          ? "goodUntrusted"
          : roll === 9
            ? "cannotCheck"
            : "unsigned";
  const signed = status !== "unsigned";
  return {
    oid,
    status,
    signer: signed && status !== "cannotCheck" ? `${author.name} <${author.email}>` : null,
    key: signed ? oid.slice(0, 16).toUpperCase() : null,
    fingerprint: signed ? oid.toUpperCase() : null,
    trust: status === "good" ? "fully" : signed ? "undefined" : null,
    output: signed ? `gpg: Signature made with key ${oid.slice(0, 16).toUpperCase()}` : "",
  };
}

function shortlog({ repoId, options }: { repoId: RepoId; options: ShortlogOptions }): AuthorStatistics[] {
  const counts = new Map<string, AuthorStatistics>();
  for (const commit of mockRepo(repoId).commits) {
    const person = options.committers ? commit.committer : commit.author;
    if (options.since !== undefined && commit.committer.time < options.since) continue;
    if (options.until !== undefined && commit.committer.time > options.until) continue;
    if (options.merges !== undefined && commit.parents.length > 1 !== options.merges) continue;
    const entry = counts.get(person.email) ?? { name: person.name, email: person.email, commits: 0 };
    entry.commits++;
    counts.set(person.email, entry);
  }
  logCommand(repoId, ["shortlog", "--summary", "--numbered", "--email", "--branches"], {
    durationMs: 54,
    isInternal: true,
  });
  return [...counts.values()].sort((a, b) => b.commits - a.commits);
}

function compare({ repoId, left, right }: { repoId: RepoId; left: string; right: string }): BranchComparison {
  const a = resolve(repoId, left);
  const b = resolve(repoId, right);
  const ofLeft = reachable(repoId, [a]);
  const ofRight = reachable(repoId, [b]);
  const { commits } = mockRepo(repoId);
  const listed = byOid(repoId);
  const all = [...[...looseCommits.values()].filter(({ oid }) => !listed.has(oid)), ...commits];
  const only = (own: Set<string>, other: Set<string>) =>
    all.filter((commit) => own.has(commit.oid) && !other.has(commit.oid));
  const summary = (commit: Commit) => ({
    oid: commit.oid,
    subject: commit.subject,
    authorName: commit.author.name,
    time: commit.committer.time,
  });
  const onlyLeft = only(ofLeft, ofRight);
  const onlyRight = only(ofRight, ofLeft);
  const base = commits.find((commit) => ofLeft.has(commit.oid) && ofRight.has(commit.oid));
  return {
    mergeBases: base ? [base.oid] : [],
    onlyLeft: onlyLeft.slice(0, 200).map(summary),
    onlyRight: onlyRight.slice(0, 200).map(summary),
    leftTotal: onlyLeft.length,
    rightTotal: onlyRight.length,
  };
}

export const mockHandlers: MockHandlers = {
  history_page: logPage,
  history_commit: ({ repoId, revision }) => detail(repoId, revision),
  history_signatures: ({ repoId, revisions }) =>
    (revisions as string[]).map((revision) => signature(repoId, revision)),
  diff_files: ({ repoId, target }) => targetFiles(repoId, target),
  diff_file: fileDiff,
  history_file: fileHistory,
  history_lines: lineHistory,
  history_shortlog: shortlog,
  branch_compare: compare,
};
