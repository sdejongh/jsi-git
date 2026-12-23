import type { ForgeAccount } from "@/bindings/ForgeAccount";
import type { PlatformKind } from "@/bindings/forge/PlatformKind";
import type { LocalChanges } from "@/bindings/LocalChanges";
import type { PromptAnswer } from "@/bindings/PromptAnswer";
import type { PullOptions } from "@/bindings/PullOptions";
import type { PullResult } from "@/bindings/PullResult";
import type { PushOptions } from "@/bindings/PushOptions";
import type { PushResult } from "@/bindings/PushResult";
import type { RepoPrograms } from "@/bindings/RepoPrograms";
import type { SwitchOutcome } from "@/bindings/SwitchOutcome";
import type { SwitchTarget } from "@/bindings/SwitchTarget";
import type { UndoOutcome } from "@/bindings/UndoOutcome";
import type { SettingsPatch } from "../settings";
import type { AppInfo, RegisteredRepo, Registry, RepoId, RepoSummary, Scope } from "../types";
import {
  answerPrompt,
  askMock,
  asOperation,
  cancelMock,
  changed,
  clearMockLog,
  emitMock,
  logCommand,
  type MockHandlers,
  mockError,
  mockLog,
  openPrompts,
  pause,
  playProgress,
} from "./core";
import { createMockRepo, createMockState, type MockRepo, type MockState, undoEntry } from "./data";
import { createSides } from "./diffs";

interface MockOptions {
  settings?: SettingsPatch;
  openTabs?: RepoId[];
  /** The view each repository was left on. */
  views?: Record<RepoId, string>;
  /** An account on the server of most repositories, which then runs this platform. */
  account?: PlatformKind;
}

const demoAccount = (platform: PlatformKind): ForgeAccount => ({
  id: "account-1",
  platform,
  webUrl: "https://git.example.org",
  login: "robin",
  name: "Robin Mercier",
  allowInsecureHttp: false,
  useForGit: false,
});

function patchSettings(patch: SettingsPatch): void {
  const { settings } = state;
  for (const [section, values] of Object.entries(patch)) {
    Object.assign(settings[section as keyof typeof settings], values);
  }
}

/** Chooses what the backend saved in an earlier session. Call before the interface reads it. */
export function configureMock({ settings, openTabs, views, account }: MockOptions): void {
  if (settings) patchSettings(settings);
  if (account) state.settings.forge.accounts = [demoAccount(account)];
  const { registry } = state;
  if (openTabs) Object.assign(registry, { openTabs: [...openTabs], activeTab: openTabs[0] ?? null });
  for (const repo of registry.repositories) repo.lastView = views?.[repo.id] ?? repo.lastView;
}

let gitMissing = false;
let state: MockState = createMockState();

/**
 * In a browser, the address chooses how to start, to see a screen without clicking to it:
 * `?mode=compact&theme=dark&language=fr`, `?welcome`, `?git=missing`, `?account=gitlab`.
 */
function readAddress(): void {
  const address = new URLSearchParams(window.location.search);
  const values = ["mode", "theme", "language"].flatMap((name) => {
    const value = address.get(name);
    return value ? [[name, value]] : [];
  });
  patchSettings({ interface: { ...Object.fromEntries(values), onboarded: !address.has("welcome") } });
  gitMissing = address.get("git") === "missing";
  const account = address.get("account");
  if (account) state.settings.forge.accounts = [demoAccount(account as PlatformKind)];
}
readAddress();

/** For tests: back to the initial repositories. */
export function resetMockState(): void {
  state = createMockState();
}

/** The data of a repository, for handlers written in features. */
export function mockRepo(repoId: RepoId): MockRepo {
  const repo = state.repos.get(repoId);
  if (!repo) throw mockError("notRegistered", `Unknown repository: ${repoId}`);
  if (repo.repo.missing) {
    throw mockError(
      "directoryNotFound",
      `fatal: cannot change to '${repo.repo.path}': No such file or directory`,
    );
  }
  if (!repo.repo.trusted) {
    throw mockError("untrustedRepository", `'${repo.repo.path}' is not trusted yet`);
  }
  return repo;
}

/** Changes the summary of a repository, and tells the interface. */
export function updateSummary(
  repoId: RepoId,
  { branch, ...values }: Partial<Omit<RepoSummary, "branch">> & { branch?: Partial<RepoSummary["branch"]> },
  ...scopes: Scope[]
): void {
  const { summary, branches } = mockRepo(repoId);
  Object.assign(summary, values);
  Object.assign(summary.branch, branch);
  const { upstream } = branches.local.find((item) => item.isHead) ?? {};
  if (upstream) Object.assign(upstream, { ahead: summary.branch.ahead, behind: summary.branch.behind });
  changed(repoId, ...scopes);
}

function registryChanged(): void {
  emitMock("registry:changed", structuredClone(state.registry));
}

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

function addRepo(path: string, groupId: string | null, upstream?: null, trusted = true): RepoId {
  const { repositories } = state.registry;
  const known = repositories.find((repo) => repo.path === path);
  if (known) return known.id;
  const repo: RegisteredRepo = {
    id: `repo-${state.repos.size + 1}`,
    name: nameOf(path),
    path,
    kind: "normal",
    groupId,
    parentId: null,
    missing: false,
    trusted,
    lastOpenedAt: null,
    lastView: null,
  };
  const seed = { name: repo.name, folder: path, group: groupId, upstream };
  state.repos.set(repo.id, createMockRepo(repo, seed, state.repos.size));
  repositories.push(repo);
  if (trusted) state.registry.trustedFolders.push(path);
  registryChanged();
  return repo.id;
}

/** Moves an item before another, or to the end. */
function moveBefore<T>(list: T[], item: T | undefined, before: T | undefined): void {
  if (item === undefined) return;
  list.splice(list.indexOf(item), 1);
  list.splice(before === undefined ? list.length : list.indexOf(before), 0, item);
}

/** A handler that changes the list of repositories. */
const onRegistry =
  // biome-ignore lint/suspicious/noExplicitAny: the shape depends on the command
    <Args = any, T = void>(change: (registry: Registry, args: Args) => T) =>
    (args: Args): T => {
      const result = change(state.registry, args);
      registryChanged();
      return result;
    };

function appInfo(): AppInfo {
  return {
    version: "0.1.0",
    platform: "linux",
    git: gitMissing
      ? { type: "unusable", error: mockError("gitNotFound", "git was not found in the PATH", "") }
      : { type: "found", path: "/usr/bin/git", version: "2.52.0" },
    problems: [],
  };
}

function branchArgs(target: SwitchTarget): string[] {
  if (target.type === "newBranch") return ["--create", target.name, target.start ?? "HEAD"];
  if (target.type === "detached") return ["--detach", target.revision];
  return [target.name];
}

async function switchBranch({
  repoId,
  target,
  changes,
}: {
  repoId: RepoId;
  target: SwitchTarget;
  changes: LocalChanges | null;
}): Promise<SwitchOutcome> {
  const repo = mockRepo(repoId);
  await pause(260);
  const name = target.type === "detached" ? null : target.name;
  const isDirty = repo.files.some((file) => file.kind === "tracked");
  const isBlocked = isDirty && name === "develop";
  if (isBlocked && (changes ?? "keep") === "keep") {
    return { type: "blocked", files: ["src/config.rs", "src/routes/session.rs"], untracked: [] };
  }
  const { local } = repo.branches;
  if (target.type === "newBranch") {
    const [first] = local;
    if (first) local.push({ ...first, name: target.name, fullName: `refs/heads/${target.name}` });
  }
  for (const branch of local) branch.isHead = branch.name === name;
  const upstream = local.find((branch) => branch.isHead)?.upstream;
  logCommand(repoId, ["switch", ...branchArgs(target)], { durationMs: 64 });
  if (isBlocked) repo.files = repo.files.filter((file) => file.kind === "untracked");
  updateSummary(
    repoId,
    {
      branch: {
        name,
        upstream: upstream?.name ?? null,
        ahead: upstream?.ahead ?? 0,
        behind: upstream?.behind ?? 0,
      },
      changes: repo.files.length,
    },
    "refs",
    "status",
  );
  return { type: "switched", stash: null, conflicts: [], notRestored: [] };
}

async function pull({
  repoId,
  opId,
  options,
}: {
  repoId: RepoId;
  opId: string;
  options: PullOptions | null;
}): Promise<PullResult> {
  const { branch } = mockRepo(repoId).summary;
  await playProgress(opId, repoId, ["Receiving objects", "Updating files"]);
  if (branch.ahead > 0 && branch.behind > 0 && !options?.mode) {
    const error = mockError(
      "divergentBranches",
      "fatal: Need to specify how to reconcile divergent branches.",
    );
    logCommand(repoId, ["pull", "--progress"], { durationMs: 900, error });
    throw error;
  }
  logCommand(repoId, ["pull", "--progress"], { durationMs: 1840 });
  const outcome = branch.behind === 0 ? "upToDate" : branch.ahead === 0 ? "fastForwarded" : "merged";
  updateSummary(repoId, { branch: { behind: 0 }, lastFetchedAt: Date.now() }, "refs", "status");
  mockRepo(repoId).undo.unshift(undoEntry("pull", branch.name));
  return {
    outcome: { type: options?.mode === "rebase" && outcome === "merged" ? "rebased" : outcome },
    oldOid: branch.oid,
    newOid: branch.oid,
    autostashConflicts: [],
  };
}

async function push({
  repoId,
  opId,
  remote,
  refs,
  options,
}: {
  repoId: RepoId;
  opId: string;
  remote: string;
  refs: { source: string | null; destination: string }[];
  options: PushOptions | null;
}): Promise<PushResult> {
  const { branch } = mockRepo(repoId).summary;
  const isRejected = branch.behind > 0;
  const name = branch.name ?? "HEAD";
  const args = ["push", "--porcelain", ...(options?.setUpstream ? ["--set-upstream"] : []), remote, name];
  await playProgress(opId, repoId, ["Writing objects"], isRejected ? 500 : 1500);
  const report = (status: PushResult["refs"][number]["status"], summary: string, messages: string) => ({
    success: !isRejected,
    refs: refs.map(({ source, destination }) => ({ url: remote, source, destination, status, summary })),
    messages,
  });
  if (isRejected) {
    const messages = `error: failed to push some refs to '${remote}'`;
    const error = mockError("nonFastForward", messages);
    logCommand(repoId, args, { durationMs: 512, error });
    return report("nonFastForward", "[rejected] (non-fast-forward)", messages);
  }
  logCommand(repoId, args, { durationMs: 1530 });
  updateSummary(
    repoId,
    { branch: { ahead: 0, upstream: branch.upstream ?? `${remote}/${name}`, upstreamGone: false } },
    "refs",
  );
  return report("fastForwarded", "a81f0c2..3f1c9a2", "");
}

/** Clones anything. An address with "private" asks for a name and a password, one with "ssh:" for trust. */
async function clone({
  url,
  path,
  groupId,
  opId,
}: {
  url: string;
  path: string;
  groupId: string | null;
  opId: string;
}): Promise<RepoId> {
  const host = /^(?:\w+:\/\/)?(?:[^@/]*@)?([^/:]+)/.exec(url)?.[1] ?? url;
  if (url.startsWith("ssh:")) {
    const answer = await askMock(opId, {
      kind: "hostKey",
      host,
      fingerprint: "ED25519 SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU",
      message: `The authenticity of host '${host}' can't be established.\nAre you sure you want to continue connecting (yes/no/[fingerprint])?`,
    });
    if (answer.type === "confirm" && !answer.accepted) {
      throw mockError("hostKeyVerification", "Host key verification failed.");
    }
  }
  if (url.includes("private")) {
    const name = await askMock(opId, {
      kind: "username",
      host,
      message: `Username for 'https://${host}': `,
      canRemember: true,
    });
    const username = name.type === "value" ? name.value : null;
    for (let isRetry = false; ; isRetry = true) {
      const answer = await askMock(opId, {
        kind: "password",
        host,
        username,
        message: `Password for 'https://${username}@${host}': `,
        canRemember: true,
        isRetry,
      });
      if (answer.type === "value" && answer.value !== "wrong") break;
    }
  }
  await playProgress(opId, null, ["Receiving objects", "Resolving deltas", "Updating files"], 3000);
  logCommand(null, ["clone", "--progress", "--end-of-options", url, path], { durationMs: 3012 });
  return addRepo(path, groupId);
}

/** Like the backend, records the undo itself: that is what redo reverts. */
function revert(direction: "undo" | "redo") {
  return async ({ repoId }: { repoId: RepoId }): Promise<UndoOutcome> => {
    const { undo, redo, reverted, restores } = mockRepo(repoId);
    const [from, to] = direction === "undo" ? [undo, redo] : [redo, undo];
    await pause(200);
    const target = from.shift();
    if (!target) throw mockError("nothingToUndo", "There is nothing to undo.");
    const entry = { ...undoEntry("undo", target.operation), reverts: target.id };
    const restore = restores.get(target.id);
    if (restore) restores.set(entry.id, restore());
    reverted.push(target);
    to.unshift(entry);
    changed(repoId, "refs", "status", "stash", "operation");
    return { type: "done", redo: entry.id };
  };
}

type Repo = { repoId: RepoId };

const untrustedPrograms: RepoPrograms = {
  hooks: [
    { name: "post-checkout", submodule: null },
    { name: "pre-commit", submodule: "vendor/parser" },
  ],
  settings: [{ key: "core.fsmonitor", value: "./tools/watch.sh --quiet", submodule: null }],
  includesFiles: true,
  isIncomplete: false,
};

export const baseHandlers: MockHandlers = {
  app_info: appInfo,
  app_detect_git: () => {
    gitMissing = false;
    return appInfo();
  },
  app_installed_tools: () => ({
    editors: [
      { name: "Visual Studio Code", command: { program: "code", args: [] } },
      { name: "GNOME Text Editor", command: { program: "gnome-text-editor", args: [] } },
    ],
  }),
  app_pick_directory: () => "/home/robin/projects",
  app_pick_file: () => "/home/robin/downloads/harbor.bundle",
  app_pick_save_file: ({ defaultName }: { defaultName: string }) => `/home/robin/${defaultName}`,
  app_open_folder: () => null,
  app_open_terminal: () => null,
  app_open_url: ({ url }: { url: string }) => void window.open(url, "_blank", "noopener"),

  settings_get: () => state.settings,
  settings_update: ({ patch }: { patch: SettingsPatch }) => {
    patchSettings(patch);
    emitMock("settings:changed", structuredClone(state.settings));
    return state.settings;
  },

  repo_list: () => state.registry,
  repo_summary: ({ repoId }: Repo) => {
    const { summary } = mockRepo(repoId);
    logCommand(repoId, ["status", "--porcelain=v2", "--branch", "-z"], { durationMs: 18, isInternal: true });
    return summary;
  },
  repo_info: ({ repoId }: Repo) => mockRepo(repoId).info,
  repo_open: onRegistry<Repo>((registry, { repoId }) => {
    if (!registry.openTabs.includes(repoId)) registry.openTabs.push(repoId);
    registry.activeTab = repoId;
  }),
  repo_close: onRegistry<Repo>((registry, { repoId }) => {
    const index = registry.openTabs.indexOf(repoId);
    if (index === -1) return;
    registry.openTabs.splice(index, 1);
    if (registry.activeTab === repoId) {
      registry.activeTab = registry.openTabs[index] ?? registry.openTabs.at(-1) ?? null;
    }
  }),
  repo_set_view: onRegistry<Repo & { view: string | null }>((registry, { repoId, view }) => {
    const repo = registry.repositories.find((item) => item.id === repoId);
    if (repo) repo.lastView = view;
  }),
  tab_move: onRegistry<Repo & { beforeId: RepoId | null }>(({ openTabs }, { repoId, beforeId }) =>
    moveBefore(openTabs, repoId, beforeId ?? undefined),
  ),
  // What was downloaded is not trusted yet.
  repo_add: ({ path, groupId }: { path: string; groupId: string | null }) =>
    addRepo(path, groupId, undefined, !path.includes("/downloads/")),
  repo_programs: (): RepoPrograms => structuredClone(untrustedPrograms),
  repo_trust: onRegistry<Repo>((registry, { repoId }) => {
    const repo = registry.repositories.find((item) => item.id === repoId);
    if (!repo || repo.trusted) return;
    repo.trusted = true;
    registry.trustedFolders.push(repo.path);
  }),
  repo_distrust: onRegistry<{ path: string }>((registry, { path }) => {
    registry.trustedFolders = registry.trustedFolders.filter((folder) => folder !== path);
    const concerned = registry.repositories.filter((repo) => repo.path === path);
    for (const repo of concerned) repo.trusted = false;
    registry.openTabs = registry.openTabs.filter((id) => !concerned.some((repo) => repo.id === id));
    if (!registry.openTabs.includes(registry.activeTab ?? "")) {
      registry.activeTab = registry.openTabs[0] ?? null;
    }
  }),
  repo_scan: async ({ path }: { path: string }) => {
    await pause(500);
    return ["compass", "field-notes", "tools/release-bot"].map((name) => `${path}/${name}`);
  },
  repo_create: ({ path, groupId }: { path: string; groupId: string | null }) => addRepo(path, groupId, null),
  repo_clone: asOperation("repo_clone", clone),
  repo_forget: onRegistry<Repo>((registry, { repoId }) => {
    registry.repositories = registry.repositories.filter((repo) => repo.id !== repoId);
    registry.openTabs = registry.openTabs.filter((id) => id !== repoId);
    if (registry.activeTab === repoId) registry.activeTab = registry.openTabs[0] ?? null;
  }),
  repo_rename: onRegistry<Repo & { name: string | null }>((registry, { repoId, name }) => {
    const repo = registry.repositories.find((item) => item.id === repoId);
    if (repo) repo.name = name ?? nameOf(repo.path);
  }),
  repo_relocate: onRegistry<Repo & { path: string }>((registry, { repoId, path }) => {
    const repo = registry.repositories.find((item) => item.id === repoId);
    if (repo) Object.assign(repo, { path, missing: false });
  }),
  repo_move: onRegistry<Repo & { groupId: string | null; beforeId: RepoId | null }>(
    ({ repositories }, { repoId, groupId, beforeId }) => {
      const repo = repositories.find((item) => item.id === repoId);
      if (repo) repo.groupId = groupId;
      moveBefore(
        repositories,
        repo,
        repositories.find((item) => item.id === beforeId),
      );
    },
  ),
  group_create: onRegistry(({ groups }, { name }: { name: string }) => {
    const group = { id: `group-${Date.now()}`, name, collapsed: false };
    groups.push(group);
    return group;
  }),
  group_rename: onRegistry(({ groups }, { groupId, name }: { groupId: string; name: string }) => {
    const group = groups.find((item) => item.id === groupId);
    if (group) group.name = name;
  }),
  group_set_collapsed: onRegistry(
    ({ groups }, { groupId, collapsed }: { groupId: string; collapsed: boolean }) => {
      const group = groups.find((item) => item.id === groupId);
      if (group) group.collapsed = collapsed;
    },
  ),
  group_move: onRegistry(({ groups }, { groupId, beforeId }: { groupId: string; beforeId: string | null }) =>
    moveBefore(
      groups,
      groups.find((item) => item.id === groupId),
      groups.find((item) => item.id === beforeId),
    ),
  ),
  group_delete: onRegistry((registry, { groupId }: { groupId: string }) => {
    registry.groups = registry.groups.filter((group) => group.id !== groupId);
    for (const repo of registry.repositories) if (repo.groupId === groupId) repo.groupId = null;
  }),

  diff_sides: ({ path }: { path: string }) => createSides(path),

  branch_list: ({ repoId }: Repo) => mockRepo(repoId).branches,
  branch_switch: asOperation("branch_switch", switchBranch),
  tag_list: ({ repoId }: Repo) => mockRepo(repoId).tags,
  stash_list: ({ repoId }: Repo) => mockRepo(repoId).stashes,

  console_run: asOperation(
    "console_run",
    async ({
      repoId,
      opId,
      args,
      confirmed,
    }: Repo & { opId: string; args: string[]; confirmed: boolean }) => {
      if (args[0] === "gc" && !confirmed) throw mockError("confirmationRequired", "git gc deletes objects");
      await pause(120);
      const isKnown = args[0] !== "nope";
      const text = isKnown ? `a81f0c2 git ${args.join(" ")}\n` : "git: 'nope' is not a git command.\n";
      emitMock("console:output", { opId, stream: isKnown ? "stdout" : "stderr", text });
      logCommand(repoId, args, { durationMs: 120 });
      return { exitCode: isKnown ? 0 : 1, truncated: false };
    },
  ),

  remote_list: ({ repoId }: Repo) => mockRepo(repoId).remotes,
  remote_add: ({ repoId, name, url }: Repo & { name: string; url: string }) => {
    const { remotes } = mockRepo(repoId);
    if (remotes.some((remote) => remote.name === name)) {
      throw mockError("alreadyExists", `error: remote ${name} already exists.`);
    }
    remotes.push({
      name,
      urls: [url],
      pushUrls: [],
      fetchRefspecs: [`+refs/heads/*:refs/remotes/${name}/*`],
    });
    changed(repoId, "config");
  },
  remote_fetch: asOperation("remote_fetch", async ({ repoId, opId }: Repo & { opId: string }) => {
    mockRepo(repoId);
    await playProgress(opId, repoId, ["Counting objects", "Receiving objects"]);
    logCommand(repoId, ["fetch", "--progress", "--all"], { durationMs: 1612 });
    updateSummary(repoId, { lastFetchedAt: Date.now() }, "refs");
    return [];
  }),
  remote_pull: asOperation("remote_pull", pull),
  remote_push_destination: ({ repoId, branch }: Repo & { branch: string }) =>
    mockRepo(repoId).summary.branch.upstream && {
      remote: "origin",
      destination: `refs/heads/${branch}`,
      isConfigured: true,
    },
  remote_push: asOperation("remote_push", push),

  op_list: () => [],
  op_cancel: ({ opId }: { opId: string }) => cancelMock(opId),
  command_log_list: ({ repoId }: { repoId?: RepoId | null }) =>
    mockLog().filter((command) => !repoId || command.repoId === repoId),
  command_log_clear: clearMockLog,

  prompt_list: () => ({ prompts: openPrompts(), editors: [] }),
  prompt_reply: ({ promptId, answer }: { promptId: string; answer: PromptAnswer }) =>
    answerPrompt(promptId, answer),
  editor_reply: () => null,
  credential_status: () => null,
  credential_list: () => [],
  credential_forget: () => null,

  undo_state: ({ repoId }: Repo) => {
    const { undo, redo, reverted } = mockRepo(repoId);
    return {
      undo: undo[0] ?? null,
      redo: redo[0] ?? null,
      entries: [...undo, ...redo, ...reverted].sort((a, b) => b.createdAt - a.createdAt),
    };
  },
  undo_undo: asOperation("undo_undo", revert("undo")),
  undo_redo: asOperation("undo_redo", revert("redo")),
};
