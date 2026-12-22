import i18n from "i18next";
import type { AddSubmoduleOptions } from "@/bindings/AddSubmoduleOptions";
import type { Submodule } from "@/bindings/Submodule";
import type { UpdateSubmoduleOptions } from "@/bindings/UpdateSubmoduleOptions";
import {
  confirmDestructive,
  formatCommand,
  hasLosses,
  joinPath,
  lossesOf,
  openDialog,
  toast,
} from "@/components";
import { guard, navigate, runOperation, showConflicts, undoOperation } from "@/extensions";
import { openFolder, repositoryAt } from "@/extensions/openFolder";
import { getRepository } from "@/ipc/repo";
import { stagePaths } from "@/ipc/stage";
import {
  addSubmodule,
  deinitSubmodules,
  fetchSubmodules,
  getSubmoduleContent,
  initSubmodules,
  listSubmodules,
  removeSubmodule,
  setSubmoduleBranch,
  setSubmoduleUrl,
  syncSubmodules,
  updateSubmodules,
} from "@/ipc/submodule";
import type { RepoId, Scope } from "@/ipc/types";
import { useWorkspace } from "@/stores/workspace";
import { AddSubmoduleDialog, type AddSubmoduleForm } from "./AddSubmoduleDialog";
import { ForeachDialog } from "./ForeachDialog";
import { isAbsent, submoduleKey } from "./model";
import { SettingsDialog } from "./SettingsDialog";
import { UpdateDialog } from "./UpdateDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`submodules:${key}`, values);
const refresh: Scope[] = ["status", "refs", "config"];
/** Nothing to give back but that it worked. */
const done = async (work: Promise<unknown>) => {
  await work;
  return true;
};

export const openAdd = (repoId: RepoId, initial?: AddSubmoduleForm) =>
  openDialog(<AddSubmoduleDialog repoId={repoId} initial={initial} />);
/** Without a submodule, for all of them. */
export const openUpdate = (repoId: RepoId, submodule?: Submodule) =>
  openDialog(<UpdateDialog repoId={repoId} submodule={submodule} />);
export const openSettings = (repoId: RepoId, submodule: Submodule) =>
  openDialog(<SettingsDialog repoId={repoId} submodule={submodule} />);
export const openForeach = (repoId: RepoId) => openDialog(<ForeachDialog repoId={repoId} />);

/** Where a submodule is on this computer. */
function folderOf(repoId: RepoId, path: string): string {
  return joinPath(getRepository(repoId)?.path ?? "", path);
}

export const openSubmodule = (repoId: RepoId, { path }: Submodule) => openFolder(folderOf(repoId, path));

export function addCommand(url: string, path: string, options: AddSubmoduleOptions): string {
  return formatCommand(
    "submodule",
    "add",
    options.force && "--force",
    options.branch && `--branch=${options.branch}`,
    options.name && `--name=${options.name}`,
    options.depth !== undefined && `--depth=${options.depth}`,
    "--",
    url || "…",
    path || "…",
  );
}

export async function add(
  repoId: RepoId,
  url: string,
  path: string,
  options: AddSubmoduleOptions,
): Promise<boolean> {
  const added = await runOperation({
    repoId,
    title: text("add.running", { path }),
    command: addCommand(url, path, options),
    run: (opId) => done(addSubmodule(repoId, opId, url, path, options)),
    refresh,
  });
  if (!added) return false;
  toast({
    tone: "success",
    title: text("add.done", { path }),
    description: text("add.doneHelp"),
    action: { label: text("toCommit"), onSelect: () => navigate("changes", {}, repoId) },
  });
  navigate("submodules", { key: submoduleKey(path) }, repoId);
  return true;
}

export function updateCommand(paths: readonly string[], options: UpdateSubmoduleOptions): string {
  return formatCommand(
    "submodule",
    "update",
    options.init && "--init",
    options.recursive && "--recursive",
    options.remote && "--remote",
    options.force && "--force",
    options.noFetch && "--no-fetch",
    options.mode && `--${options.mode}`,
    options.depth !== undefined && `--depth=${options.depth}`,
    options.jobs !== undefined && `--jobs=${options.jobs}`,
    ...(paths.length > 0 ? ["--", ...paths] : []),
  );
}

/** Puts the recorded commit, or the latest one, in the folders. Empty `paths` means all of them. */
export const update = (
  repoId: RepoId,
  paths: string[],
  options: UpdateSubmoduleOptions = { init: true, recursive: true },
): Promise<void> =>
  guard(repoId, async () => {
    const command = updateCommand(paths, options);
    const present = (await listSubmodules(repoId, false)).filter(
      (item) => !isAbsent(item) && (paths.length === 0 || paths.includes(item.path)),
    );
    // A merge or a rebase takes the commits along; a checkout leaves them behind.
    const leaves = !options.mode || options.mode === "checkout";
    const contents = await Promise.all(
      present
        .filter((item) => options.force || (leaves && item.state === "differentCommit") || options.remote)
        .map(({ path }) => getSubmoduleContent(repoId, path)),
    );
    const lost = {
      changed: options.force ? contents.flatMap(({ changed }) => changed) : [],
      onlyHere: leaves ? contents.reduce((sum, { onlyHere }) => sum + onlyHere, 0) : 0,
    };
    if (options.force || lost.onlyHere > 0) {
      const confirmed = await confirmDestructive({
        title: text("update.confirmTitle"),
        description: text(lost.onlyHere > 0 ? "update.confirmCommits" : "update.confirmForce"),
        losses: lossesOf(lost),
        confirmLabel: text(options.force ? "update.discard" : "update.leave"),
        command,
      });
      if (!confirmed) return;
    }
    await runOperation({
      repoId,
      title: text(options.remote ? "update.latestRunning" : "update.running"),
      command,
      run: (opId) => done(updateSubmodules(repoId, opId, paths, options, options.force === true)),
      success: text(options.remote ? "update.latestDone" : "update.done"),
      refresh,
    });
  });

/** Stages the commit that is checked out: the next commit of the project uses it. */
export async function record(repoId: RepoId, { path }: Submodule): Promise<void> {
  const staged = await runOperation({
    repoId,
    title: text("record.running"),
    command: formatCommand("add", "--", path),
    run: (opId) => done(stagePaths(repoId, [path], opId)),
    refresh,
  });
  if (!staged) return;
  toast({
    tone: "success",
    title: text("record.done", { path }),
    description: text("record.doneHelp"),
    action: { label: text("toCommit"), onSelect: () => navigate("changes", {}, repoId) },
  });
}

export const resolve = (repoId: RepoId) => showConflicts(repoId);

export const init = (repoId: RepoId, paths: string[]) =>
  runOperation({
    repoId,
    title: text("init.running"),
    command: formatCommand("submodule", "init", ...(paths.length > 0 ? ["--", ...paths] : [])),
    run: () => done(initSubmodules(repoId, paths)),
    success: text("init.done"),
    refresh,
  });

export const sync = (repoId: RepoId, paths: string[]) =>
  runOperation({
    repoId,
    title: text("sync.running"),
    command: formatCommand("submodule", "sync", "--recursive", ...(paths.length > 0 ? ["--", ...paths] : [])),
    run: () => done(syncSubmodules(repoId, paths, true)),
    success: text("sync.done"),
    refresh,
  });

export const fetchAll = (repoId: RepoId) =>
  runOperation({
    repoId,
    title: text("fetch.running"),
    command: formatCommand("submodule", "foreach", "--recursive", "git fetch"),
    run: (opId) => done(fetchSubmodules(repoId, opId, true)),
    success: text("fetch.done"),
    refresh,
  });

/** Changes only what is different. Null follows the default branch. */
export async function configure(
  repoId: RepoId,
  { path, url: oldUrl, branch: oldBranch }: Submodule,
  { url, branch }: { url: string; branch: string | null },
): Promise<void> {
  const commands = [
    branch !== oldBranch &&
      formatCommand(
        "submodule",
        "set-branch",
        branch === null ? "--default" : `--branch=${branch}`,
        "--",
        path,
      ),
    url !== oldUrl && formatCommand("submodule", "set-url", "--", path, url),
  ].filter((command) => command !== false);
  if (commands.length === 0) return;
  const changed = await runOperation({
    repoId,
    title: text("settings.running", { path }),
    command: commands.join("\n"),
    run: async () => {
      if (branch !== oldBranch) await setSubmoduleBranch(repoId, path, branch);
      if (url !== oldUrl) await setSubmoduleUrl(repoId, path, url);
      return true;
    },
    refresh,
  });
  if (!changed) return;
  toast({
    tone: "success",
    title: text("settings.done"),
    description: text("settings.doneHelp"),
    action: { label: text("toCommit"), onSelect: () => navigate("changes", {}, repoId) },
  });
}

/** What would be lost with the folder, asked when there is something. Null when the user gives up. */
async function askToEmpty(
  repoId: RepoId,
  { path }: Submodule,
  what: "deinit" | "remove",
): Promise<{ force: boolean; confirmed: boolean } | null> {
  const content = await getSubmoduleContent(repoId, path);
  const force = content.changed.length + content.untracked.length > 0;
  if (!hasLosses(content)) return { force, confirmed: false };
  const confirmed = await confirmDestructive({
    title: text(`${what}.title`, { path }),
    description: text(`${what}.help`),
    losses: lossesOf(content),
    lossesTitle: text("onlyThere"),
    confirmLabel: text(`${what}.confirm`),
    command: emptyCommand(what, path, force),
  });
  return confirmed ? { force, confirmed } : null;
}

const emptyCommand = (what: "deinit" | "remove", path: string, force: boolean) =>
  [
    formatCommand("submodule", "deinit", force && "--force", "--", path),
    ...(what === "remove" ? [formatCommand("rm", force && "--force", "--", path)] : []),
  ].join("\n");

/** Its tab would show a folder without a repository. */
function closeTabOf(repoId: RepoId, path: string): void {
  const tab = repositoryAt(folderOf(repoId, path));
  if (tab) useWorkspace.getState().closeTab(tab.id);
}

/** Empties the folder. The project keeps the submodule. */
export const deinit = (repoId: RepoId, submodule: Submodule): Promise<void> =>
  guard(repoId, async () => {
    const answer = await askToEmpty(repoId, submodule, "deinit");
    if (!answer) return;
    const { path } = submodule;
    closeTabOf(repoId, path);
    const emptied = await runOperation({
      repoId,
      title: text("deinit.running", { path }),
      command: emptyCommand("deinit", path, answer.force),
      run: (opId) => done(deinitSubmodules(repoId, opId, [path], answer.force, answer.confirmed)),
      refresh,
    });
    if (!emptied) return;
    toast({
      tone: "success",
      title: text("deinit.done", { path }),
      action: { label: text("download"), onSelect: () => void update(repoId, [path]) },
    });
  });

export const remove = (repoId: RepoId, submodule: Submodule): Promise<void> =>
  guard(repoId, async () => {
    const answer = isAbsent(submodule)
      ? { force: false, confirmed: false }
      : await askToEmpty(repoId, submodule, "remove");
    if (!answer) return;
    const { path } = submodule;
    closeTabOf(repoId, path);
    const removed = await runOperation({
      repoId,
      title: text("remove.running", { path }),
      command: emptyCommand("remove", path, answer.force),
      run: (opId) => done(removeSubmodule(repoId, opId, path, answer.force, answer.confirmed)),
      refresh,
    });
    if (!removed) return;
    toast({
      tone: "success",
      title: text("remove.done", { path }),
      description: text("remove.doneHelp"),
      // Undo brings back the entry; the files come from the repository that git kept.
      onUndo: () =>
        void undoOperation(repoId).then(() => (isAbsent(submodule) ? undefined : update(repoId, [path]))),
    });
  });
