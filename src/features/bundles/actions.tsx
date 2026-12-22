import i18n from "i18next";
import type { BundleContent } from "@/bindings/BundleContent";
import type { BundleRefspec } from "@/bindings/BundleRefspec";
import { confirmDestructive, formatCommand, openDialog, splitPath } from "@/components";
import { shortRef } from "@/components/refs";
import { runOperation } from "@/extensions";
import { openFolder } from "@/extensions/openFolder";
import { createBundle, fetchBundle } from "@/ipc/bundle";
import type { GitError } from "@/ipc/errors";
import { cloneRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { CloneDialog } from "./CloneDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`bundles:${key}`, values);

export const openClone = (file: string, branch: string | null) =>
  openDialog(<CloneDialog file={file} branch={branch} />);

export const createCommand = (file: string, { all, include, exclude, since }: BundleContent): string =>
  formatCommand(
    "bundle",
    "create",
    file || "…",
    since && `--since=${since}`,
    all && "--all",
    ...(include ?? []).map(shortRef),
    ...(exclude ?? []).map((revision) => `^${shortRef(revision)}`),
  );

/** Writes the file. Asks first when there is one already: nothing brings it back. */
export async function create(repoId: RepoId, file: string, content: BundleContent): Promise<boolean> {
  const command = createCommand(file, content);
  const { name } = splitPath(file);
  let exists = false;
  const run = (confirmed: boolean) =>
    runOperation({
      repoId,
      title: text("create.running"),
      command,
      run: async (opId) => {
        await createBundle(repoId, opId, file, content, confirmed);
        return true;
      },
      success: text("create.done", { name }),
      onError: (error: GitError) => {
        exists = error.kind === "confirmationRequired";
        return exists;
      },
      refresh: [],
    });
  if (await run(false)) return true;
  if (!exists) return false;
  const confirmed = await confirmDestructive({
    title: text("create.replaceTitle", { name }),
    description: text("create.replaceHelp"),
    losses: [{ key: file, label: <span className="break-all font-mono text-sm">{file}</span> }],
    confirmLabel: text("create.replace"),
    command,
  });
  return confirmed ? ((await run(true)) ?? false) : false;
}

export const fetchCommand = (file: string, refspecs: readonly BundleRefspec[]): string =>
  formatCommand(
    "fetch",
    file,
    ...refspecs.map(({ source, destination, force }) => `${force ? "+" : ""}${source}:${destination}`),
  );

export const fetch = (repoId: RepoId, file: string, refspecs: BundleRefspec[]) =>
  runOperation({
    repoId,
    title: text("fetch.running"),
    command: fetchCommand(file, refspecs),
    run: async (opId) => {
      await fetchBundle(repoId, opId, file, refspecs);
      return true;
    },
    success: text("fetch.done", { count: refspecs.length }),
    undoable: true,
    refresh: ["refs"],
  });

/** The file becomes the remote of the clone, as any address. */
export async function clone(file: string, path: string, branch: string | null): Promise<boolean> {
  const repoId = await runOperation({
    repoId: null,
    title: text("clone.running", { name: splitPath(path).name }),
    command: cloneCommand(file, path, branch),
    run: (opId) => cloneRepository({ url: file, path, options: branch ? { branch } : {}, opId }),
    success: text("clone.done", { name: splitPath(path).name }),
  });
  if (repoId === undefined) return false;
  await openFolder(path);
  return true;
}

export const cloneCommand = (file: string, path: string, branch: string | null): string =>
  formatCommand("clone", branch && `--branch=${branch}`, file, path || "…");
