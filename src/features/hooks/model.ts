import type { Hook } from "@/bindings/Hook";

/** The hooks of git, by the moment they run. Those of `usual` are what most people look for. */
const groups = {
  usual: ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "pre-push", "post-checkout"],
  combining: ["pre-merge-commit", "post-merge", "pre-rebase", "post-rewrite"],
  mail: ["applypatch-msg", "pre-applypatch", "post-applypatch", "sendemail-validate"],
  server: ["pre-receive", "update", "proc-receive", "post-receive", "post-update", "push-to-checkout"],
  inside: ["reference-transaction", "pre-auto-gc", "fsmonitor-watchman", "post-index-change"],
  perforce: ["p4-changelist", "p4-prepare-changelist", "p4-post-changelist", "p4-pre-submit"],
} as const;

export type HookGroup = keyof typeof groups;
const order = Object.values(groups).flat() as string[];

/** Null for a file that git does not run by itself. */
export const groupOf = (name: string): HookGroup | null =>
  (Object.keys(groups) as HookGroup[]).find((group) => (groups[group] as readonly string[]).includes(name)) ??
  null;

/** What the hook refuses when it fails. Git goes on after the others. */
const stops = new Set([
  "pre-commit",
  "prepare-commit-msg",
  "commit-msg",
  "pre-merge-commit",
  "pre-push",
  "pre-rebase",
  "applypatch-msg",
  "pre-applypatch",
  "sendemail-validate",
  "pre-receive",
  "update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "p4-changelist",
  "p4-prepare-changelist",
  "p4-pre-submit",
]);
export const canStop = (name: string) => stops.has(name);

export const exists = ({ state }: Hook) => state === "active" || state === "disabled";

/** In the order of the groups, so that turning a hook on does not move it. */
export function arrange(hooks: readonly Hook[], shown: "usual" | "all"): Hook[] {
  const place = (name: string) => {
    const at = order.indexOf(name);
    return at === -1 ? order.length : at;
  };
  return hooks
    .filter((hook) => shown === "all" || exists(hook) || groupOf(hook.name) === "usual")
    .sort((a, b) => place(a.name) - place(b.name) || a.name.localeCompare(b.name));
}

/** What git gives the hook, to try it as git would. */
export const usualArguments: Readonly<Record<string, readonly string[]>> = {
  "commit-msg": [".git/COMMIT_EDITMSG"],
  "prepare-commit-msg": [".git/COMMIT_EDITMSG"],
  "applypatch-msg": [".git/COMMIT_EDITMSG"],
  "post-merge": ["0"],
  "post-rewrite": ["amend"],
};
