import i18n from "i18next";
import type { InspectedRef } from "@/bindings/InspectedRef";
import type { RefFormat } from "@/bindings/RefFormat";
import { confirmDestructive, formatCommand } from "@/components";
import { navigate, runOperation } from "@/extensions";
import { deleteRef, deleteSymbolicRef, migrateRefFormat, setSymbolicRef, updateRef } from "@/ipc/plumbing";
import { convertGrafts, createReplacement, deleteReplacement, editObject, graftCommit } from "@/ipc/replace";
import type { RepoId } from "@/ipc/types";
import { expectedOf } from "./model";
import { visit } from "./trail";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`internals:${key}`, values);

export const viewId = "internals";

/** Shows an object, with links to those it is made of. */
export function inspect(repoId: RepoId, revision: string): void {
  visit(repoId, revision);
  navigate(viewId, { tab: "objects" }, repoId);
}

async function change(
  repoId: RepoId,
  title: string,
  command: string,
  run: (opId: string) => Promise<unknown>,
  success: string,
  undoable = true,
): Promise<boolean> {
  const isDone = await runOperation({
    repoId,
    title,
    command,
    run: async (opId) => {
      await run(opId);
      return true;
    },
    success,
    undoable,
    refresh: ["refs", "status", "config"],
  });
  return isDone ?? false;
}

/** Restore points record what a ref points at, not that it follows another one. */
const confirmSymbolic = (name: string, target: string, command: string, confirmLabel: string) =>
  confirmDestructive({
    title: text("refs.symbolicTitle", { name }),
    description: text("refs.symbolicHelp"),
    lossesTitle: text("refs.symbolicList"),
    losses: [{ key: name, label: <code>{`${name} → ${target}`}</code> }],
    confirmLabel,
    command,
  });

/** Moves a ref, or makes it when `ref` is null. */
export async function moveRef(
  repoId: RepoId,
  ref: InspectedRef | null,
  name: string,
  target: string,
  message: string | null,
): Promise<boolean> {
  const command = formatCommand("update-ref", ...(message ? ["-m", message] : []), name, target);
  const follows = ref?.symbolicTarget;
  if (follows && !(await confirmSymbolic(name, follows, command, text("refs.move")))) return false;
  return change(
    repoId,
    text("refs.changing"),
    command,
    () => updateRef(repoId, name, target, expectedOf(ref), message, Boolean(follows)),
    text(ref ? "refs.moved" : "refs.created", { name }),
    !follows,
  );
}

/** Makes a ref follow another one. For `HEAD`, that changes the current branch without touching the files. */
export async function pointAt(
  repoId: RepoId,
  ref: InspectedRef | null,
  name: string,
  target: string,
): Promise<boolean> {
  const command = formatCommand("symbolic-ref", name, target);
  const isHead = name === "HEAD";
  const follows = ref?.symbolicTarget;
  if (!isHead && follows && !(await confirmSymbolic(name, follows, command, text("refs.point")))) {
    return false;
  }
  return change(
    repoId,
    text("refs.changing"),
    command,
    () => setSymbolicRef(repoId, name, target, !isHead && Boolean(follows)),
    text("refs.pointed", { name, target }),
    isHead,
  );
}

export async function removeRef(repoId: RepoId, ref: InspectedRef): Promise<void> {
  const { name, oid, symbolicTarget } = ref;
  if (symbolicTarget) {
    const command = formatCommand("symbolic-ref", "--delete", name);
    if (!(await confirmSymbolic(name, symbolicTarget, command, text("refs.delete")))) return;
    await change(
      repoId,
      text("refs.changing"),
      command,
      () => deleteSymbolicRef(repoId, name, true),
      text("refs.deleted", { name }),
      false,
    );
    return;
  }
  await change(
    repoId,
    text("refs.changing"),
    formatCommand("update-ref", "-d", name, oid),
    () => deleteRef(repoId, name, oid, false),
    text("refs.deleted", { name }),
  );
}

export const replaceObject = (repoId: RepoId, object: string, replacement: string, force: boolean) =>
  change(
    repoId,
    text("replace.changing"),
    formatCommand("replace", ...(force ? ["--force"] : []), object, replacement),
    () => createReplacement(repoId, object, replacement, force),
    text("replace.done"),
  );

export const graft = (repoId: RepoId, commit: string, parents: string[], force: boolean) =>
  change(
    repoId,
    text("replace.changing"),
    formatCommand("replace", ...(force ? ["--force"] : []), "--graft", commit, ...parents),
    () => graftCommit(repoId, commit, parents, force),
    text("replace.grafted"),
  );

export const saveObject = (repoId: RepoId, object: string, content: string, force: boolean) =>
  change(
    repoId,
    text("replace.changing"),
    formatCommand("replace", ...(force ? ["--force"] : []), "--edit", object),
    () => editObject(repoId, object, content, force),
    text("replace.edited"),
  );

export const removeReplacement = (repoId: RepoId, original: string) =>
  change(
    repoId,
    text("replace.changing"),
    formatCommand("replace", "--delete", original),
    () => deleteReplacement(repoId, original),
    text("replace.removed"),
  );

export const convertGraftFile = (repoId: RepoId) =>
  change(
    repoId,
    text("replace.changing"),
    formatCommand("replace", "--convert-graft-file"),
    () => convertGrafts(repoId),
    text("replace.converted"),
  );

/** Tries the conversion first: git says then what would stop it, before anything has changed. */
export async function convertStorage(repoId: RepoId, from: RefFormat, to: RefFormat): Promise<void> {
  const command = (isDry: boolean) =>
    formatCommand("refs", "migrate", `--ref-format=${to}`, ...(isDry ? ["--dry-run"] : []));
  const isPossible = await change(
    repoId,
    text("storage.trying"),
    command(true),
    (opId) => migrateRefFormat(repoId, to, true, false, opId),
    text("storage.possible"),
    false,
  );
  if (!isPossible) return;
  const isSure = await confirmDestructive({
    title: text("storage.confirm", { format: to }),
    description: text(to === "reftable" ? "storage.confirmHelp" : "storage.confirmBack"),
    lossesTitle: text("storage.now"),
    losses: [{ key: from, label: text(`storage.${from}.label`) }],
    confirmLabel: text("storage.convert"),
    command: command(false),
  });
  if (!isSure) return;
  await change(
    repoId,
    text("storage.converting"),
    command(false),
    (opId) => migrateRefFormat(repoId, to, false, true, opId),
    text("storage.done", { format: to }),
    false,
  );
}
