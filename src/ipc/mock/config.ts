import type { ConfigEntry } from "@/bindings/ConfigEntry";
import type { ConfigTarget } from "@/bindings/ConfigTarget";
import type { RegisteredRepo, RepoId } from "../types";
import type { MockRepo } from "./data";
import { baseHandlers, mockRepo } from "./handlers";

/** The settings of the fake repositories, in the order git reads them. */
export interface MockSetting {
  scope: ConfigEntry["scope"];
  origin: string;
  /** Section and name in lower case, as git prints them. */
  key: string;
  value: string;
}

export const globalFile = "/home/robin/.gitconfig";
const systemFile = "/etc/gitconfig";
const localFile = (repo: MockRepo) => `${repo.repo.path}/.git/config`;
const order: ConfigEntry["scope"][] = ["system", "global", "local", "worktree"];

const all = new WeakMap<MockRepo, MockSetting[]>();

export const canonicalKey = (key: string) =>
  key.replace(/^[^.]+/, (part) => part.toLowerCase()).replace(/[^.]+$/, (part) => part.toLowerCase());

/** dotfiles has no identity, and harbor-api signs with SSH. */
export function settingsOf(repoId: RepoId): MockSetting[] {
  const repo = mockRepo(repoId);
  const known = all.get(repo);
  if (known) return known;
  const { name } = repo.repo;
  const own = (scope: ConfigEntry["scope"], origin: string, values: [string, string][]) =>
    values.map(([key, value]) => ({ scope, origin, key, value }));
  const settings = [
    ...own("system", systemFile, [["core.symlinks", "true"]]),
    ...own("global", globalFile, [
      ...(name === "dotfiles"
        ? []
        : ([
            ["user.name", "Robin Mercier"],
            ["user.email", "robin@example.org"],
          ] as [string, string][])),
      ["init.defaultbranch", "main"],
      ["alias.st", "status --short --branch"],
      ["alias.lg", "log --graph --oneline --decorate"],
      ["alias.cleanup", "!git branch --merged | grep -v main | xargs git branch -d"],
      ["credential.helper", "libsecret"],
      ["url.https://robin:t0ken@git.example.org/.insteadof", "work:"],
    ]),
    ...own("local", localFile(repo), [
      ["core.repositoryformatversion", "0"],
      ["core.bare", "false"],
      ...repo.remotes.flatMap((remote): [string, string][] => [
        [`remote.${remote.name}.url`, remote.urls[0] ?? ""],
        [`remote.${remote.name}.fetch`, `+refs/heads/*:refs/remotes/${remote.name}/*`],
      ]),
      ...(name === "harbor-api"
        ? ([["user.signingkey", "~/.ssh/id_ed25519.pub"]] as [string, string][])
        : []),
    ]),
  ];
  all.set(repo, settings);
  return settings;
}

const programs = /^(core\.(editor|pager|sshcommand|hookspath|askpass)|credential\.(.*\.)?helper)$/;
export const isProgram = (key: string, value: string) =>
  programs.test(canonicalKey(key)) || (/^alias\./i.test(key) && value.startsWith("!"));

const mask = (text: string) => text.replace(/:\/\/[^/@]*@/g, "://***@");

export const entriesOf = (repoId: RepoId): ConfigEntry[] =>
  settingsOf(repoId).map(({ key, value, ...rest }) => {
    const shown = /token|password|secret|smtppass/.test(key) ? "***" : mask(value);
    return {
      ...rest,
      key: mask(key),
      value: shown,
      isMasked: shown !== value || mask(key) !== key,
      runsProgram: isProgram(key, value),
    };
  });

/** The value git uses. */
export const settingValue = (repoId: RepoId, key: string) =>
  settingsOf(repoId).findLast((setting) => setting.key === key);

const repositories = () => {
  const registry = baseHandlers.repo_list?.({}) as { repositories: RegisteredRepo[] };
  return registry.repositories.filter(({ missing, trusted }) => !missing && trusted);
};
/** Any repository will do to read the settings of the user. */
export const anyRepo = () => (repositories()[0] as { id: RepoId }).id;

function placeOf(repo: MockRepo, target: ConfigTarget): Pick<MockSetting, "scope" | "origin"> {
  switch (target.type) {
    case "system":
      return { scope: "system", origin: systemFile };
    case "global":
      return { scope: "global", origin: globalFile };
    case "file": {
      const scope = target.path === systemFile ? "system" : target.path === globalFile ? "global" : "local";
      return { scope, origin: target.path };
    }
    default:
      return { scope: target.type, origin: localFile(repo) };
  }
}

/** Changes the settings of one file. Those of the user change for every repository. */
export function changeSettings(
  repoId: RepoId | null,
  target: ConfigTarget,
  change: (own: MockSetting[], place: Pick<MockSetting, "scope" | "origin">) => MockSetting[],
): RepoId[] {
  const { scope } = placeOf(mockRepo(repoId ?? anyRepo()), target);
  const ids =
    scope === "local" || scope === "worktree" ? [repoId as RepoId] : repositories().map(({ id }) => id);
  for (const id of ids) {
    const repo = mockRepo(id);
    const place = placeOf(repo, target);
    const isOwn = (item: MockSetting) => item.scope === place.scope && item.origin === place.origin;
    const settings = settingsOf(id);
    const next = [...settings.filter((item) => !isOwn(item)), ...change(settings.filter(isOwn), place)];
    next.sort((a, b) => order.indexOf(a.scope) - order.indexOf(b.scope));
    all.set(repo, next);
  }
  return ids;
}
