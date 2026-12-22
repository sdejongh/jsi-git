import type { ConfigEntry } from "@/bindings/ConfigEntry";
import type { ConfigScope } from "@/bindings/ConfigScope";

export type UserScope = "global" | "local";

export interface EverydaySetting {
  /** As git documents it. */
  key: string;
  /** The answers to choose from. Without them, a text is typed. */
  values?: readonly string[];
  /** What git does when nothing is set, among `values`. */
  fallback?: string;
  /** Only read when a repository is created. */
  userOnly?: boolean;
  mono?: boolean;
}

const yesNo = { values: ["true", "false"], fallback: "false" };

/** What most people set once. The texts are in `config:everyday`, by key without its dots. */
export const everyday: readonly { id: string; settings: readonly EverydaySetting[] }[] = [
  { id: "identity", settings: [{ key: "user.name" }, { key: "user.email" }] },
  {
    id: "signing",
    settings: [
      { key: "commit.gpgSign", ...yesNo },
      { key: "gpg.format", values: ["openpgp", "ssh", "x509"], fallback: "openpgp" },
      { key: "user.signingKey", mono: true },
      { key: "tag.gpgSign", ...yesNo },
    ],
  },
  {
    id: "sync",
    settings: [
      { key: "pull.rebase", values: ["false", "true", "merges"] },
      { key: "rebase.autoStash", ...yesNo },
      { key: "fetch.prune", ...yesNo },
      { key: "push.autoSetupRemote", ...yesNo },
      { key: "push.followTags", ...yesNo },
    ],
  },
  {
    id: "files",
    settings: [
      { key: "core.autocrlf", values: ["input", "true", "false"], fallback: "false" },
      { key: "core.excludesFile", mono: true },
    ],
  },
  {
    id: "conflicts",
    settings: [
      { key: "merge.conflictStyle", values: ["merge", "diff3", "zdiff3"], fallback: "merge" },
      { key: "rerere.enabled", ...yesNo },
    ],
  },
  { id: "start", settings: [{ key: "init.defaultBranch", userOnly: true, mono: true }] },
];

/** `commit.gpgSign` is `commit_gpgSign` in the texts: a dot would start a level. */
export const textKey = (key: string) => key.replaceAll(".", "_");

/** Git ignores the case of the section and of the name, not of what is between them. */
export function canonical(key: string): string {
  const first = key.indexOf(".");
  const last = key.lastIndexOf(".");
  if (first === -1) return key.toLowerCase();
  return key.slice(0, first).toLowerCase() + key.slice(first, last) + key.slice(last).toLowerCase();
}

/** `remote.origin.url` is in the section `remote.origin`. */
export const sectionOf = (key: string) => key.slice(0, key.lastIndexOf("."));

/** Why git would refuse a name, or null. */
export function keyProblem(key: string): "section" | "name" | null {
  const first = key.indexOf(".");
  const name = key.slice(key.lastIndexOf(".") + 1);
  if (first < 1 || !/^[a-z0-9][a-z0-9-]*$/i.test(key.slice(0, first))) return "section";
  return /^[a-z][a-z0-9-]*$/i.test(name) ? null : "name";
}

/** A name without a value means yes. */
export const readValue = (entry: ConfigEntry) => entry.value ?? "true";

export const entriesFor = (entries: readonly ConfigEntry[], key: string) =>
  entries.filter((entry) => entry.key === canonical(key));

const rank: Record<ConfigScope, number> = { system: 0, global: 1, local: 2, worktree: 3 };

export interface SettingState {
  /** Written in this scope, the one that counts last. */
  own: ConfigEntry[];
  /** What applies without them. */
  inherited: ConfigEntry | null;
  /** What hides them, in a narrower scope. */
  hiddenBy: ConfigEntry | null;
}

/** Where the value of a setting comes from, seen from one scope. */
export function stateOf(entries: readonly ConfigEntry[], key: string, scope: ConfigScope): SettingState {
  const found = entriesFor(entries, key);
  return {
    own: found.filter((entry) => entry.scope === scope),
    inherited: found.findLast((entry) => rank[entry.scope] < rank[scope]) ?? null,
    hiddenBy: found.findLast((entry) => rank[entry.scope] > rank[scope]) ?? null,
  };
}

/** The answer a value stands for: git takes `yes`, `on` and `1` for `true`. */
export function toChoice({ values }: EverydaySetting, value: string): string {
  const lower = value.toLowerCase();
  if (values?.includes(lower)) return lower;
  if (values?.includes("true")) {
    if (["yes", "on", "1"].includes(lower)) return "true";
    if (["no", "off", "0", ""].includes(lower)) return "false";
  }
  return value;
}
