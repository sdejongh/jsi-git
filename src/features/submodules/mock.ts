import type { AddSubmoduleOptions } from "@/bindings/AddSubmoduleOptions";
import type { Submodule } from "@/bindings/Submodule";
import type { Subtree } from "@/bindings/Subtree";
import type { SubtreeOptions } from "@/bindings/SubtreeOptions";
import type { UpdateSubmoduleOptions } from "@/bindings/UpdateSubmoduleOptions";
import type { WorktreeContent } from "@/bindings/WorktreeContent";
import {
  asOperation,
  changed,
  logCommand,
  type MockHandlers,
  mockError,
  mockRepo,
  pause,
  playProgress,
} from "@/ipc/mock";
import type { MockRepo, Restore } from "@/ipc/mock/data";
import { newOid } from "@/ipc/mock/refs";
import { restorePoint } from "@/ipc/mock/worktree";
import type { RepoId } from "@/ipc/types";

type Repo = { repoId: RepoId };
type One = Repo & { path: string };
type Many = Repo & { paths: string[] };
type Running = { opId: string };

interface Modules {
  submodules: Submodule[];
  subtrees: Subtree[];
}
const known = new WeakMap<MockRepo, Modules>();

function submodule(path: string, values: Partial<Submodule> = {}): Submodule {
  const recorded = newOid();
  const url = `https://example.org/shared/${path.split("/").at(-1)}.git`;
  return {
    path,
    name: path,
    url,
    configuredUrl: url,
    branch: null,
    recorded,
    checkedOut: recorded,
    ahead: null,
    behind: null,
    incoming: 0,
    state: "upToDate",
    hasModifiedFiles: false,
    hasUntrackedFiles: false,
    depth: 0,
    ...values,
  };
}

/** The repository with the submodule in the changes has one in each state. */
function modulesOf(repo: MockRepo): Modules {
  const found = known.get(repo);
  if (found) return found;
  const isSeeded = repo.repo.name === "harbor-web";
  const modules: Modules = isSeeded
    ? {
        submodules: [
          submodule("docs/theme", { incoming: 4, branch: "stable" }),
          submodule("vendor/charts", {
            state: "differentCommit",
            checkedOut: newOid(),
            ahead: 2,
            behind: 0,
            hasModifiedFiles: true,
          }),
          submodule("vendor/charts/palettes", { depth: 1 }),
          submodule("vendor/icons", {
            state: "differentCommit",
            checkedOut: newOid(),
            ahead: 0,
            behind: 3,
          }),
          submodule("vendor/maps", {
            state: "notInitialized",
            checkedOut: null,
            configuredUrl: null,
            incoming: null,
          }),
        ],
        subtrees: [
          {
            prefix: "tools/lint",
            squash: true,
            commit: newOid(),
            time: Math.floor(Date.now() / 1000) - 864000,
          },
        ],
      }
    : { submodules: [], subtrees: [] };
  known.set(repo, modules);
  return modules;
}

function find(repo: MockRepo, path: string): Submodule {
  const found = modulesOf(repo).submodules.find((item) => item.path === path);
  if (!found) throw mockError("pathNotFound", `error: pathspec '${path}' did not match any file(s)`);
  return found;
}

/** Those named, or all the direct ones, as git does. */
function chosen(repo: MockRepo, paths: readonly string[]): Submodule[] {
  if (paths.length > 0) return paths.map((path) => find(repo, path));
  return modulesOf(repo).submodules.filter(({ depth }) => depth === 0);
}

const contentOf = (item: Submodule): WorktreeContent => ({
  changed: item.hasModifiedFiles ? [`${item.path}/src/axis.ts`] : [],
  untracked: item.hasUntrackedFiles ? [`${item.path}/notes.md`] : [],
  ignored: item.path === "vendor/charts" ? [`${item.path}/node_modules/`] : [],
  onlyHere: 0,
});

/** Without `force` git refuses to delete work, and the application asks for the ignored files. */
function checkEmptying(items: readonly Submodule[], force: boolean, confirmed: boolean | null): void {
  const contents = items.filter((item) => item.checkedOut).map(contentOf);
  if (!confirmed && (force || contents.some(({ ignored }) => ignored.length > 0))) {
    throw mockError("confirmationRequired", "discarding the changes of submodules");
  }
  if (!force && contents.some((item) => item.changed.length + item.untracked.length > 0)) {
    throw mockError("dirtyWorktree", "error: the following file has local modifications");
  }
}

const empty = (item: Submodule) =>
  Object.assign(item, {
    state: "notInitialized",
    checkedOut: null,
    configuredUrl: null,
    ahead: null,
    behind: null,
    incoming: null,
    hasModifiedFiles: false,
    hasUntrackedFiles: false,
  });

async function update({
  repoId,
  opId,
  paths,
  options,
  confirmed,
}: Many & Running & { options: UpdateSubmoduleOptions | null; confirmed: boolean | null }): Promise<void> {
  const repo = mockRepo(repoId);
  const { init, remote, force } = options ?? {};
  if (force && !confirmed) throw mockError("confirmationRequired", "discarding the changes of submodules");
  const items = chosen(repo, paths);
  await playProgress(opId, repoId, ["Receiving objects"], 900);
  for (const item of items) {
    if (item.state === "conflicted" || (item.state === "notInitialized" && !init)) continue;
    const moves = remote && item.incoming;
    Object.assign(item, {
      checkedOut: moves ? newOid() : item.recorded,
      state: moves ? "differentCommit" : "upToDate",
      ahead: moves ? item.incoming : null,
      behind: moves ? 0 : null,
      incoming: moves ? 0 : (item.incoming ?? 0),
      configuredUrl: item.url,
      ...(force && { hasModifiedFiles: false }),
    });
  }
  logCommand(repoId, ["submodule", "update", ...(remote ? ["--remote"] : []), "--", ...paths]);
  changed(repoId, "status", "config");
}

function requireClean(repo: MockRepo): void {
  if (repo.files.some((file) => file.kind === "tracked")) {
    throw mockError("dirtyWorktree", "fatal: working tree has modifications.  Cannot add.");
  }
}

type FromElsewhere = Repo &
  Running & { prefix: string; repository: string; reference: string; options: SubtreeOptions | null };

const joining = (operation: string, verb: string) =>
  asOperation(
    `subtree_${verb}`,
    async ({ repoId, opId, prefix, repository, reference, options }: FromElsewhere) => {
      const repo = mockRepo(repoId);
      requireClean(repo);
      await playProgress(opId, repoId, ["Receiving objects"], 900);
      restorePoint(repoId, operation, prefix);
      const modules = modulesOf(repo);
      const subtree: Subtree = {
        prefix,
        squash: options?.squash ?? false,
        commit: newOid(),
        time: Math.floor(Date.now() / 1000),
      };
      modules.subtrees = [...modules.subtrees.filter((item) => item.prefix !== prefix), subtree].sort(
        (a, b) => a.prefix.localeCompare(b.prefix),
      );
      logCommand(repoId, ["subtree", verb, `--prefix=${prefix}`, repository, reference]);
      changed(repoId, "refs", "status");
    },
  );

export const mockHandlers: MockHandlers = {
  submodule_list: ({ repoId, recursive }: Repo & { recursive: boolean }) =>
    modulesOf(mockRepo(repoId)).submodules.filter(({ depth }) => recursive || depth === 0),
  submodule_content: ({ repoId, path }: One) => contentOf(find(mockRepo(repoId), path)),
  submodule_add: asOperation(
    "submodule_add",
    async ({
      repoId,
      opId,
      url,
      path,
      options,
    }: Repo & Running & { url: string; path: string | null; options: AddSubmoduleOptions | null }) => {
      const modules = modulesOf(mockRepo(repoId));
      const at = path ?? url.split("/").at(-1) ?? url;
      if (modules.submodules.some((item) => item.path === at)) {
        throw mockError("alreadyExists", `fatal: '${at}' already exists in the index`);
      }
      await playProgress(opId, repoId, ["Receiving objects", "Resolving deltas"], 1200);
      const added = submodule(at, { url, configuredUrl: url, branch: options?.branch ?? null });
      modules.submodules = [...modules.submodules, added].sort((a, b) => a.path.localeCompare(b.path));
      logCommand(repoId, ["submodule", "add", "--", url, at]);
      changed(repoId, "status", "config");
    },
  ),
  submodule_init: ({ repoId, paths }: Many) => {
    for (const item of chosen(mockRepo(repoId), paths)) {
      if (item.state === "notInitialized") item.state = "notCheckedOut";
      item.configuredUrl = item.url;
    }
    logCommand(repoId, ["submodule", "init", "--", ...paths]);
    changed(repoId, "status", "config");
  },
  submodule_update: asOperation("submodule_update", update),
  submodule_sync: ({ repoId, paths }: Many) => {
    for (const item of chosen(mockRepo(repoId), paths)) if (item.configuredUrl) item.configuredUrl = item.url;
    logCommand(repoId, ["submodule", "sync", "--recursive", "--", ...paths]);
    changed(repoId, "status", "config");
  },
  submodule_deinit: asOperation(
    "submodule_deinit",
    async ({
      repoId,
      paths,
      force,
      all,
      confirmed,
    }: Many & { force: boolean; all: boolean; confirmed: boolean | null }) => {
      const repo = mockRepo(repoId);
      const items = paths.length > 0 || all ? chosen(repo, paths) : [];
      checkEmptying(items, force, confirmed);
      await pause(200);
      for (const item of items) empty(item);
      logCommand(repoId, ["submodule", "deinit", ...(force ? ["--force"] : []), "--", ...paths]);
      changed(repoId, "status", "config");
    },
  ),
  submodule_remove: asOperation(
    "submodule_remove",
    async ({ repoId, path, force, confirmed }: One & { force: boolean; confirmed: boolean | null }) => {
      const repo = mockRepo(repoId);
      const item = find(repo, path);
      checkEmptying([item], force, confirmed);
      await pause(200);
      const modules = modulesOf(repo);
      const before = modules.submodules;
      restorePoint(repoId, "submoduleRemove", path);
      const [entry] = repo.undo;
      const removed = before.filter((other) => other !== item && !other.path.startsWith(`${path}/`));
      // The entry comes back, not the files.
      const put = (to: Submodule[], from: Submodule[]): Restore => {
        return () => {
          empty(item);
          modules.submodules = to;
          return put(from, to);
        };
      };
      if (entry) repo.restores.set(entry.id, put(before, removed));
      modules.submodules = removed;
      logCommand(repoId, ["rm", ...(force ? ["--force"] : []), "--", path]);
      changed(repoId, "status", "config");
    },
  ),
  submodule_set_branch: ({ repoId, path, branch }: One & { branch: string | null }) => {
    find(mockRepo(repoId), path).branch = branch;
    logCommand(repoId, ["submodule", "set-branch", branch ? `--branch=${branch}` : "--default", "--", path]);
    changed(repoId, "status", "config");
  },
  submodule_set_url: ({ repoId, path, url }: One & { url: string }) => {
    Object.assign(find(mockRepo(repoId), path), { url, configuredUrl: url });
    logCommand(repoId, ["submodule", "set-url", "--", path, url]);
    changed(repoId, "status", "config");
  },
  submodule_fetch: asOperation("submodule_fetch", async ({ repoId, opId }: Repo & Running) => {
    await playProgress(opId, repoId, ["Receiving objects"], 900);
    logCommand(repoId, ["fetch", "--progress"]);
    changed(repoId, "status");
  }),
  submodule_foreach: asOperation(
    "submodule_foreach",
    async ({ repoId, command, confirmed }: Repo & { command: string; confirmed: boolean | null }) => {
      if (!confirmed) throw mockError("confirmationRequired", "what a command does in submodules");
      await pause(300);
      logCommand(repoId, ["submodule", "foreach", command]);
      return modulesOf(mockRepo(repoId))
        .submodules.filter(({ checkedOut }) => checkedOut)
        .map(({ path }) => `Entering '${path}'\n## HEAD (no branch)\n`)
        .join("");
    },
  ),

  subtree_installed: ({ repoId }: Repo) => mockRepo(repoId).repo.name !== "harbor-infra",
  subtree_list: ({ repoId }: Repo) => modulesOf(mockRepo(repoId)).subtrees,
  subtree_add: joining("subtreeAdd", "add"),
  subtree_pull: joining("subtreePull", "pull"),
  subtree_merge: asOperation(
    "subtree_merge",
    async ({ repoId, prefix, commit }: Repo & { prefix: string; commit: string }) => {
      requireClean(mockRepo(repoId));
      await pause(300);
      restorePoint(repoId, "subtreeMerge", prefix);
      logCommand(repoId, ["subtree", "merge", `--prefix=${prefix}`, commit]);
      changed(repoId, "refs", "status");
    },
  ),
  subtree_push: asOperation(
    "subtree_push",
    async ({ repoId, opId, prefix }: Repo & Running & { prefix: string }) => {
      await playProgress(opId, repoId, ["Writing objects"], 900);
      logCommand(repoId, ["subtree", "push", `--prefix=${prefix}`]);
    },
  ),
  subtree_split: asOperation(
    "subtree_split",
    async ({ repoId, prefix }: Repo & { prefix: string; branch: string | null }): Promise<string> => {
      await pause(400);
      logCommand(repoId, ["subtree", "split", `--prefix=${prefix}`]);
      return newOid();
    },
  ),
};
