import type { AttributesFile } from "@/bindings/AttributesFile";
import type { ConfigTarget } from "@/bindings/ConfigTarget";
import type { IdentityProfile } from "@/bindings/IdentityProfile";
import { changed, logCommand, type MockHandlers, mockError, mockRepo } from "@/ipc/mock";
import {
  anyRepo,
  canonicalKey,
  changeSettings,
  entriesOf,
  isProgram,
  type MockSetting,
  settingsOf,
} from "@/ipc/mock/config";
import type { RepoId } from "@/ipc/types";
import { takeRestorePoint } from "@/sequencer/mock";

type Repo = { repoId: RepoId };
type Place = { repoId: RepoId | null; target: ConfigTarget };
type Change = Place & { key: string; value: string };
type Confirmed = { confirmed?: boolean };

const refuse = (what: string) => mockError("confirmationRequired", `${what} cannot be undone`);

function change(
  { repoId, target }: Place,
  args: string[],
  edit: (own: MockSetting[], add: (key: string, value: string) => MockSetting) => MockSetting[],
): void {
  const ids = changeSettings(repoId, target, (own, place) =>
    edit(own, (key, value) => ({ ...place, key: canonicalKey(key), value })),
  );
  const where = target.type === "file" ? `--file=${target.path}` : `--${target.type}`;
  logCommand(repoId, ["config", where, ...args], { durationMs: 8 });
  for (const id of ids) changed(id, "config");
}

const several = () => mockError("invalidInput", "the setting is not set, or has several values");

/** Replaces the values that match, or adds the first one. */
function put(own: MockSetting[], next: MockSetting, matches: (item: MockSetting) => boolean): MockSetting[] {
  const at = own.findIndex(matches);
  if (at === -1) return [...own, next];
  return own.flatMap((item, i) => (i === at ? [next] : matches(item) ? [] : [item]));
}
const without = (own: MockSetting[], matches: (item: MockSetting) => boolean) => {
  const rest = own.filter((item) => !matches(item));
  if (rest.length === own.length) throw several();
  return rest;
};
const isIn = (section: string) => (item: MockSetting) =>
  item.key.slice(0, item.key.lastIndexOf(".")) === section;

interface Files {
  mailmap: string;
  attributes: Map<string, string>;
}
const files = new WeakMap<ReturnType<typeof mockRepo>, Files>();
function filesOf(repoId: RepoId): Files {
  const repo = mockRepo(repoId);
  const known = files.get(repo) ?? {
    mailmap: "Robin Mercier <robin@example.org> <robin@old-company.example>\n",
    attributes: new Map([["worktree/", "* text=auto\n*.png binary\n"]]),
  };
  files.set(repo, known);
  return known;
}
const nameOf = (file: AttributesFile) =>
  file.type === "worktree" ? `worktree/${file.directory ?? ""}` : file.type;

export const mockHandlers: MockHandlers = {
  config_entries: ({ repoId }: { repoId: RepoId | null }) =>
    repoId ? entriesOf(repoId) : entriesOf(anyRepo()).filter(({ scope }) => scope !== "local"),
  config_runs_program: ({ key, value }: { key: string; value: string }) => isProgram(key, value),
  config_set: ({ key, value, ...place }: Change) =>
    change(place, [key, value], (own, make) => {
      const matches = (item: MockSetting) => item.key === canonicalKey(key);
      if (own.filter(matches).length > 1) throw several();
      return put(own, make(key, value), matches);
    }),
  config_add: ({ key, value, ...place }: Change) =>
    change(place, ["--add", key, value], (own, make) => [...own, make(key, value)]),
  config_replace_all: ({ key, value, confirmed, ...place }: Change & Confirmed) => {
    if (!confirmed) throw refuse("replacing all the values of a setting");
    change(place, ["--replace-all", key, value], (own, make) =>
      put(own, make(key, value), (item) => item.key === canonicalKey(key)),
    );
  },
  config_replace_value: ({
    key,
    old,
    new: next,
    ...place
  }: Place & { key: string; old: string; new: string }) =>
    change(place, ["--fixed-value", "--replace-all", key, next, old], (own, make) =>
      put(own, make(key, next), (item) => item.key === canonicalKey(key) && item.value === old),
    ),
  config_unset_all: ({ key, confirmed, ...place }: Omit<Change, "value"> & Confirmed) => {
    if (!confirmed) throw refuse("removing a setting");
    change(place, ["--unset-all", key], (own) => without(own, (item) => item.key === canonicalKey(key)));
  },
  config_unset_value: ({ key, value, confirmed, ...place }: Change & Confirmed) => {
    if (!confirmed) throw refuse("removing a setting");
    change(place, ["--fixed-value", "--unset-all", key, value], (own) =>
      without(own, (item) => item.key === canonicalKey(key) && item.value === value),
    );
  },
  config_rename_section: ({ old, new: next, ...place }: Place & { old: string; new: string }) =>
    change(place, ["--rename-section", old, next], (own) =>
      own.map((item) =>
        isIn(old)(item) ? { ...item, key: next + item.key.slice(item.key.lastIndexOf(".")) } : item,
      ),
    ),
  config_remove_section: ({ section, confirmed, ...place }: Place & Confirmed & { section: string }) => {
    if (!confirmed) throw refuse("removing a section of settings");
    change(place, ["--remove-section", section], (own) => without(own, isIn(section)));
  },
  config_add_include: ({ condition, path, ...place }: Place & { condition: string | null; path: string }) => {
    const key = condition ? `includeif.${condition}.path` : "include.path";
    change(place, ["--add", key, path], (own, make) => [...own, make(key, path)]);
  },
  config_aliases: ({ repoId }: Repo) =>
    [
      ...new Map(
        settingsOf(repoId)
          .filter(({ key }) => key.startsWith("alias."))
          .map(({ key, value, scope }) => [
            key,
            { name: key.slice(6), command: value, scope, runsShell: value.startsWith("!") },
          ]),
      ).values(),
    ].sort((a, b) => a.name.localeCompare(b.name)),
  config_set_identity: ({ profile, ...place }: Place & { profile: IdentityProfile }) =>
    change(place, ["user.name", profile.name ?? ""], (own, make) => {
      const values: [string, string | boolean | undefined][] = [
        ["user.name", profile.name],
        ["user.email", profile.email],
        ["user.signingkey", profile.signingKey],
        ["gpg.format", profile.signingFormat],
        ["commit.gpgsign", profile.signCommits],
        ["tag.gpgsign", profile.signTags],
      ];
      const others = own.filter((item) => !values.some(([key]) => key === item.key));
      return [
        ...others,
        ...values.flatMap(([key, value]) => (value === undefined ? [] : [make(key, String(value))])),
      ];
    }),

  config_read_mailmap: ({ repoId }: Repo) => filesOf(repoId).mailmap,
  config_write_mailmap: ({ repoId, content }: Repo & { content: string }) => {
    takeRestorePoint(repoId, "writeMailmap", ".mailmap");
    filesOf(repoId).mailmap = content;
    changed(repoId, "status");
  },
  config_check_mailmap: ({ repoId, contacts }: Repo & { contacts: string[] }) => {
    const rules = filesOf(repoId).mailmap.split("\n");
    return contacts.map((contact) => {
      const email = /<[^>]*>/.exec(contact)?.[0] ?? contact;
      const rule = rules.find((line) => line.endsWith(` ${email}`));
      return rule ? rule.slice(0, -email.length - 1) : contact;
    });
  },
  config_read_attributes: ({ repoId, file }: Repo & { file: AttributesFile }) =>
    filesOf(repoId).attributes.get(nameOf(file)) ?? "",
  config_write_attributes: ({
    repoId,
    file,
    content,
    confirmed,
  }: Repo & Confirmed & { file: AttributesFile; content: string }) => {
    if (file.type === "worktree") takeRestorePoint(repoId, "writeAttributes", ".gitattributes");
    else if (!confirmed) throw refuse("replacing an attributes file outside the worktree");
    filesOf(repoId).attributes.set(nameOf(file), content);
    changed(repoId, "status");
  },
};
