import type { RepoId, RepoSummary, Scope } from "../types";
import { cancelMock, changed, logCommand, type MockHandlers, mockError, pause, playProgress } from "./core";
import { createFileChanges, createMockState, type MockRepo } from "./data";
import { createDiff, createSides, type DiffRequest } from "./diffs";

let state = createMockState();

/** For tests: back to the initial repositories. */
export function resetMockState(): void {
  state = createMockState();
}

/** The data of a repository, for handlers written in features. */
export function mockRepo(repoId: RepoId): MockRepo {
  const repo = state.repos.get(repoId);
  if (!repo) throw mockError("NotARepository", `Unknown repository: ${repoId}`);
  if (repo.summary.missing) {
    throw mockError(
      "NotARepository",
      `fatal: cannot change to '${repo.summary.path}': No such file or directory`,
    );
  }
  return repo;
}

function update(repoId: RepoId, values: Partial<RepoSummary>, ...scopes: Scope[]): void {
  Object.assign(mockRepo(repoId).summary, values);
  const current = mockRepo(repoId).branches.find((branch) => branch.current);
  if (current)
    Object.assign(current, { ahead: values.ahead ?? current.ahead, behind: values.behind ?? current.behind });
  changed(repoId, ...scopes);
}

function addRepo(name: string, path: string, groupId: string | null, upstream: string | null): RepoSummary {
  const template = createMockState().repos.get("repo-5") as MockRepo;
  const summary = { ...template.summary, id: `repo-${Date.now()}`, name, path, groupId, upstream };
  state.repos.set(summary.id, { ...template, summary });
  state.registry.repos.push(summary);
  return summary;
}

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

const pageSize = 200;

export const baseHandlers: MockHandlers = {
  app_info: () => ({ version: "0.1.0", gitVersion: "2.52.0", platform: "linux" }),
  app_pick_directory: () => "/home/robin/projects",
  app_open_folder: () => null,
  app_open_terminal: () => null,

  repo_list: () => state.registry,
  repo_open: ({ repoId }: { repoId: RepoId }) => {
    logCommand(repoId, ["status", "--porcelain=v2", "--branch", "-z"], 18);
    logCommand(
      repoId,
      ["for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads", "refs/remotes"],
      9,
    );
  },
  repo_close: () => null,
  repo_details: ({ repoId }: { repoId: RepoId }) => mockRepo(repoId).details,
  repo_add: ({ path, groupId }: { path: string; groupId: string | null }) => {
    if (state.registry.repos.some((repo) => repo.path === path)) {
      return state.registry.repos.find((repo) => repo.path === path);
    }
    return addRepo(nameOf(path), path, groupId, "origin/main");
  },
  repo_create: ({ path }: { path: string }) => addRepo(nameOf(path), path, null, null),
  repo_clone: async ({ url, path, opId }: { url: string; path: string; opId: string }) => {
    await playProgress(opId, null, ["Receiving objects", "Resolving deltas", "Updating files"], 3000);
    logCommand(null, ["clone", "--progress", "--end-of-options", url, path], 3012);
    return addRepo(nameOf(path), path, null, "origin/main");
  },
  repo_forget: ({ repoId }: { repoId: RepoId }) => {
    state.registry.repos = state.registry.repos.filter((repo) => repo.id !== repoId);
    state.repos.delete(repoId);
  },
  repo_move: ({
    repoId,
    groupId,
    beforeId,
  }: {
    repoId: RepoId;
    groupId: string | null;
    beforeId: RepoId | null;
  }) => {
    const { repos } = state.registry;
    const [repo] = repos.splice(
      repos.findIndex((item) => item.id === repoId),
      1,
    );
    if (!repo) return;
    repo.groupId = groupId;
    const index = beforeId === null ? -1 : repos.findIndex((item) => item.id === beforeId);
    if (index === -1) repos.push(repo);
    else repos.splice(index, 0, repo);
  },
  group_create: ({ name }: { name: string }) => {
    const group = { id: `group-${Date.now()}`, name };
    state.registry.groups.push(group);
    return group;
  },
  group_rename: ({ groupId, name }: { groupId: string; name: string }) => {
    const group = state.registry.groups.find((item) => item.id === groupId);
    if (group) group.name = name;
  },
  group_delete: ({ groupId }: { groupId: string }) => {
    state.registry.groups = state.registry.groups.filter((group) => group.id !== groupId);
    for (const repo of state.registry.repos) if (repo.groupId === groupId) repo.groupId = null;
  },

  status_get: ({ repoId }: { repoId: RepoId }) => mockRepo(repoId).status,
  diff_file: ({ repoId, target, path, options }: { repoId: RepoId } & DiffRequest) => {
    logCommand(repoId, ["diff", ...(target.type === "staged" ? ["--cached"] : []), "--", path], 11);
    return createDiff({ target, path, options });
  },
  diff_sides: ({ path }: { path: string }) => createSides(path),

  branch_list: ({ repoId }: { repoId: RepoId }) => mockRepo(repoId).branches,
  branch_switch: async ({ repoId, name }: { repoId: RepoId; name: string }) => {
    const repo = mockRepo(repoId);
    await pause(260);
    const blocked = mockError(
      "DirtyWorktree",
      "Your local changes would be overwritten by checkout.",
      "error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/config.rs\nPlease commit your changes or stash them before you switch branches.\nAborting",
    );
    if (repo.summary.changes > 0 && name === "develop") {
      logCommand(repoId, ["switch", name], 31, blocked);
      throw blocked;
    }
    for (const branch of repo.branches) branch.current = branch.name === name;
    const target = repo.branches.find((branch) => branch.current);
    logCommand(repoId, ["switch", name], 64);
    update(
      repoId,
      {
        branch: name,
        upstream: target?.upstream ?? null,
        ahead: target?.ahead ?? 0,
        behind: target?.behind ?? 0,
      },
      "refs",
      "status",
    );
  },
  tag_list: ({ repoId }: { repoId: RepoId }) => mockRepo(repoId).tags,
  stash_list: ({ repoId }: { repoId: RepoId }) => mockRepo(repoId).stashes,

  history_page: ({ repoId, cursor }: { repoId: RepoId; cursor: string | null }) => {
    const { commits } = mockRepo(repoId);
    const start = Number(cursor ?? 0);
    const end = start + pageSize;
    logCommand(repoId, ["log", "--topo-order", "-z", `--max-count=${pageSize}`, `--skip=${start}`], 42);
    return { rows: commits.slice(start, end), cursor: end < commits.length ? String(end) : null };
  },
  history_commit: ({ repoId, sha }: { repoId: RepoId; sha: string }) => {
    const commit = mockRepo(repoId).commits.find((row) => row.sha === sha);
    if (!commit) throw mockError("Unknown", `fatal: bad object ${sha}`);
    return {
      ...commit,
      body:
        commit.parents.length > 1
          ? ""
          : "The previous version counted requests per minute, so a client could send twice the limit across the boundary. A bucket that refills continuously has no boundary.\n\nRefs: HRB-214",
      committer: commit.author,
      committedAt: commit.authoredAt,
      files: createFileChanges(sha),
    };
  },

  remote_fetch: async ({ repoId, opId }: { repoId: RepoId; opId: string }) => {
    mockRepo(repoId);
    await playProgress(opId, repoId, ["Counting objects", "Receiving objects"]);
    logCommand(repoId, ["fetch", "--progress", "--prune", "origin"], 1612);
    update(repoId, { lastFetch: new Date().toISOString() }, "refs");
  },
  remote_pull: async ({ repoId, opId }: { repoId: RepoId; opId: string }) => {
    await playProgress(opId, repoId, ["Receiving objects", "Updating files"]);
    logCommand(repoId, ["pull", "--progress"], 1840);
    update(repoId, { behind: 0, lastFetch: new Date().toISOString() }, "refs", "status");
  },
  remote_push: async ({
    repoId,
    opId,
    setUpstream,
  }: {
    repoId: RepoId;
    opId: string;
    setUpstream: boolean;
  }) => {
    const { summary } = mockRepo(repoId);
    const args = [
      "push",
      "--progress",
      ...(setUpstream ? ["--set-upstream"] : []),
      "origin",
      summary.branch ?? "HEAD",
    ];
    await playProgress(opId, repoId, ["Writing objects"], summary.behind > 0 ? 500 : 1500);
    if (summary.behind > 0) {
      const rejected = mockError(
        "NonFastForward",
        "Updates were rejected because the remote contains work that you do not have locally.",
        ` ! [rejected]        ${summary.branch} -> ${summary.branch} (non-fast-forward)\nerror: failed to push some refs to 'origin'`,
      );
      logCommand(repoId, args, 512, rejected);
      throw rejected;
    }
    logCommand(repoId, args, 1530);
    update(repoId, { ahead: 0, upstream: summary.upstream ?? `origin/${summary.branch}` }, "refs");
  },

  operation_continue: ({ repoId }: { repoId: RepoId }) => {
    const { operation } = mockRepo(repoId).summary;
    if (!operation) return;
    if (operation.conflicts > 0)
      throw mockError("Conflict", "error: Committing is not possible because you have unmerged files.");
    logCommand(repoId, [operation.kind === "cherryPick" ? "cherry-pick" : operation.kind, "--continue"], 90);
    const step = (operation.step ?? 1) + 1;
    const finished = operation.total === null || step > operation.total;
    update(repoId, { operation: finished ? null : { ...operation, step } }, "operation", "refs", "status");
  },
  operation_skip: (args) => baseHandlers.operation_continue?.(args),
  operation_abort: ({ repoId }: { repoId: RepoId }) => {
    const repo = mockRepo(repoId);
    const kind = repo.summary.operation?.kind ?? "merge";
    logCommand(repoId, [kind, "--abort"], 70);
    repo.undo.unshift({ id: `u-${Date.now()}`, label: `Abort ${kind}`, createdAt: new Date().toISOString() });
    repo.status = [];
    update(repoId, { operation: null, conflicts: 0, changes: 0 }, "operation", "refs", "status");
  },
  op_cancel: ({ opId }: { opId: string }) => cancelMock(opId),

  undo_state: ({ repoId }: { repoId: RepoId }) => {
    const { undo, redo } = mockRepo(repoId);
    return { undo: undo[0] ?? null, redo: redo[0] ?? null };
  },
  undo_undo: async ({ repoId }: { repoId: RepoId }) => {
    const repo = mockRepo(repoId);
    await pause(200);
    const entry = repo.undo.shift();
    if (entry) repo.redo.unshift(entry);
    changed(repoId, "refs", "status", "stash", "operation");
  },
  undo_redo: async ({ repoId }: { repoId: RepoId }) => {
    const repo = mockRepo(repoId);
    await pause(200);
    const entry = repo.redo.shift();
    if (entry) repo.undo.unshift(entry);
    changed(repoId, "refs", "status", "stash", "operation");
  },
};
