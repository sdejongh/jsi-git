/** Changing settings. No restore point covers them: what is replaced is kept here, for the Undo of the message. */
import i18n from "i18next";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import type { ConfigScope } from "@/bindings/ConfigScope";
import type { ConfigTarget } from "@/bindings/ConfigTarget";
import type { IdentityProfile } from "@/bindings/IdentityProfile";
import { confirmDestructive, formatCommand, toast } from "@/components";
import { runOperation } from "@/extensions";
import {
  addSetting,
  getConfigEntries,
  refreshConfig,
  removeSection,
  renameSection,
  replaceSetting,
  replaceValue,
  setIdentity,
  setSetting,
  unsetSetting,
  unsetValue,
} from "@/ipc/config";
import type { RepoId } from "@/ipc/types";
import { canonical, entriesFor, readValue, sectionOf, textKey } from "./everyday";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`config:${key}`, values);

/** The file that has the setting: it may be included by the one of the scope. */
export const fileOf = (entry: ConfigEntry): ConfigTarget => ({ type: "file", path: entry.origin });
const originsOf = (entries: readonly ConfigEntry[]) => [...new Set(entries.map(({ origin }) => origin))];

/** The plain words for a setting when there are some, else its name. */
export function describeKey(key: string): string {
  const name = `config:everyday.${textKey(key)}.label`;
  return i18n.exists(name) ? i18n.t(name, "") : key;
}

interface Change {
  repoId: RepoId | null;
  title: string;
  command?: string;
  run: () => Promise<unknown>;
  success: string;
  /** Puts back what was there. Left out when that is not possible. */
  undo?: () => Promise<unknown>;
}

/** Runs a change, reads the settings again everywhere, and offers to take it back. */
async function changeConfig({ repoId, title, command, run, success, undo }: Change): Promise<boolean> {
  const isDone = await runOperation({
    repoId,
    title,
    command,
    run: async () => {
      await run();
      return true;
    },
    refresh: ["config"],
  });
  await refreshConfig();
  if (!isDone) return false;
  toast({
    tone: "success",
    title: success,
    onUndo:
      undo &&
      (() => void changeConfig({ repoId, title: text("undoing"), run: undo, success: text("undone") })),
  });
  return true;
}

function confirmLoss(entries: readonly ConfigEntry[], title: string, confirmLabel: string): Promise<boolean> {
  return confirmDestructive({
    title,
    description: text("confirm.help"),
    lossesTitle: text("confirm.list"),
    losses: entries.map((entry, i) => ({
      key: String(i),
      label: <code>{`${entry.key} = ${readValue(entry)}`}</code>,
      detail: entry.origin,
    })),
    confirmLabel,
  });
}

/** One value can be written again as it was. Several would come back in another order, a masked one not at all. */
const canRestore = (own: readonly ConfigEntry[]) =>
  own.length === 0 || (own.length === 1 && !own.some(({ isMasked }) => isMasked));

/** Sets a setting of one value in a scope, or removes it there with null. Asks first when that loses something. */
export async function saveSetting(
  repoId: RepoId | null,
  scope: ConfigScope,
  key: string,
  value: string | null,
): Promise<boolean> {
  const own = entriesFor(await getConfigEntries(repoId), key).filter((entry) => entry.scope === scope);
  const last = own.at(-1);
  if (value === null && !last) return true;
  const name = describeKey(key);
  const isRestorable = canRestore(own);
  if (!isRestorable) {
    const isSure = await confirmLoss(
      own,
      text(value === null ? "confirm.remove" : "confirm.replace", { name }),
      text(value === null ? "remove" : "replace"),
    );
    if (!isSure) return false;
  }
  const target: ConfigTarget = last ? fileOf(last) : { type: scope };
  const unset = async (entries: readonly ConfigEntry[]) => {
    for (const path of originsOf(entries)) await unsetSetting(repoId, { type: "file", path }, key, true);
  };
  const write = async () => {
    if (value === null) return unset(own);
    const here = own.filter(({ origin }) => origin === last?.origin);
    if (here.length > 1) await replaceSetting(repoId, target, key, value, true);
    else await setSetting(repoId, target, key, value);
  };
  const restore = async () => {
    if (last && value === null) await addSetting(repoId, target, last.key, readValue(last));
    else if (last) await setSetting(repoId, target, last.key, readValue(last));
    else await unsetSetting(repoId, target, key, true);
  };
  return changeConfig({
    repoId,
    title: text("saving"),
    run: write,
    success: text(value === null ? "removed" : "saved", { name }),
    undo: isRestorable ? restore : undefined,
  });
}

/** Adds a value after those the setting has. */
export const appendValue = (repoId: RepoId, target: ConfigTarget, key: string, value: string) =>
  changeConfig({
    repoId,
    title: text("saving"),
    run: () => addSetting(repoId, target, key, value),
    success: text("saved", { name: describeKey(key) }),
    undo: () => unsetValue(repoId, target, key, value, true),
  });

/** Changes one value of a setting, in the file that has it. `others` are its values in the same file. */
export async function editValue(
  repoId: RepoId,
  entry: ConfigEntry,
  others: readonly ConfigEntry[],
  value: string,
): Promise<boolean> {
  const { key } = entry;
  const target = fileOf(entry);
  const name = describeKey(key);
  const isAlone = others.length === 0;
  const isKnown = !entry.isMasked && entry.value !== null;
  // A value that is not known cannot be told apart from the others: they would all be replaced.
  if (!isKnown && !isAlone) {
    const isSure = await confirmLoss([entry, ...others], text("confirm.replace", { name }), text("replace"));
    if (!isSure) return false;
  } else if (entry.isMasked) {
    if (!(await confirmLoss([entry], text("confirm.replace", { name }), text("replace")))) return false;
  }
  return changeConfig({
    repoId,
    title: text("saving"),
    run: () => {
      if (isKnown) return replaceValue(repoId, target, key, entry.value as string, value);
      if (isAlone) return setSetting(repoId, target, key, value);
      return replaceSetting(repoId, target, key, value, true);
    },
    success: text("saved", { name }),
    undo: isKnown ? () => replaceValue(repoId, target, key, value, entry.value as string) : undefined,
  });
}

/** Removes one value of a setting, or all those of the file when they cannot be told apart. */
export async function removeValue(
  repoId: RepoId,
  entry: ConfigEntry,
  others: readonly ConfigEntry[],
): Promise<boolean> {
  const { key } = entry;
  const target = fileOf(entry);
  const name = describeKey(key);
  const isAlone = others.length === 0;
  const isKnown = !entry.isMasked && entry.value !== null;
  const canUndo = isAlone && !entry.isMasked;
  const twins = others.filter((other) => other.value === entry.value);
  const lost = isKnown ? [entry, ...twins] : [entry, ...others];
  if (!canUndo && !(await confirmLoss(lost, text("confirm.remove", { name }), text("remove")))) return false;
  return changeConfig({
    repoId,
    title: text("saving"),
    run: () =>
      isKnown && !isAlone
        ? unsetValue(repoId, target, key, entry.value as string, true)
        : unsetSetting(repoId, target, key, true),
    success: text("removed", { name }),
    undo: canUndo ? () => addSetting(repoId, target, key, readValue(entry)) : undefined,
  });
}

export const changeSectionName = (repoId: RepoId, entry: ConfigEntry, name: string) => {
  const old = sectionOf(entry.key);
  const target = fileOf(entry);
  return changeConfig({
    repoId,
    title: text("saving"),
    command: formatCommand("config", `--file=${entry.origin}`, "--rename-section", old, name),
    run: () => renameSection(repoId, target, old, name),
    success: text("section.renamed", { name }),
    undo: () => renameSection(repoId, target, name, old),
  });
};

export async function deleteSection(
  repoId: RepoId,
  entry: ConfigEntry,
  entries: readonly ConfigEntry[],
): Promise<void> {
  const section = sectionOf(entry.key);
  const lost = entries.filter(({ key, origin }) => origin === entry.origin && sectionOf(key) === section);
  if (!(await confirmLoss(lost, text("section.confirm", { name: section }), text("section.remove")))) return;
  await changeConfig({
    repoId,
    title: text("saving"),
    command: formatCommand("config", `--file=${entry.origin}`, "--remove-section", section),
    run: () => removeSection(repoId, fileOf(entry), section, true),
    success: text("section.removed", { name: section }),
  });
}

/** The identity written in this repository only, which hides the one of the user. */
export function localIdentity(entries: readonly ConfigEntry[]): IdentityProfile {
  const read = (key: string) => {
    const found = entries.findLast((entry) => entry.key === canonical(key) && entry.scope === "local");
    return found && readValue(found);
  };
  const flag = (key: string) => {
    const value = read(key);
    return value === undefined ? undefined : /^(true|yes|on|1)$/i.test(value);
  };
  const profile: IdentityProfile = {
    name: read("user.name"),
    email: read("user.email"),
    signingKey: read("user.signingKey"),
    signingFormat: read("gpg.format"),
    signCommits: flag("commit.gpgSign"),
    signTags: flag("tag.gpgSign"),
  };
  return Object.fromEntries(Object.entries(profile).filter(([, value]) => value !== undefined));
}

/** Gives this repository an identity of its own. With an empty profile, it takes back the one of the user. */
export async function applyIdentity(repoId: RepoId, profile: IdentityProfile, success: string) {
  const before = localIdentity(await getConfigEntries(repoId));
  const target: ConfigTarget = { type: "local" };
  return changeConfig({
    repoId,
    title: text("saving"),
    run: () => setIdentity(repoId, target, profile),
    success,
    undo: () => setIdentity(repoId, target, before),
  });
}
