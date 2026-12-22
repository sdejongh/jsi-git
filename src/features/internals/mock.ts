import type { ExpectedRef } from "@/bindings/ExpectedRef";
import type { IndexEntry } from "@/bindings/IndexEntry";
import type { InspectedRef } from "@/bindings/InspectedRef";
import type { ObjectActor } from "@/bindings/ObjectActor";
import type { ObjectDetail } from "@/bindings/ObjectDetail";
import type { ObjectKind } from "@/bindings/ObjectKind";
import type { ObjectTreeEntry } from "@/bindings/ObjectTreeEntry";
import type { Person } from "@/bindings/Person";
import type { RefFormat } from "@/bindings/RefFormat";
import type { Replacement } from "@/bindings/Replacement";
import type { RevisionEvaluation } from "@/bindings/RevisionEvaluation";
import { changed, logCommand, type MockHandlers, mockError } from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import type { RepoId } from "@/ipc/types";
import { headOid, messageOf, openRepo, resolve, restoring, takeRestorePoint } from "@/sequencer/mock";

type Target = { repoId: RepoId };
type Confirmed = { confirmed?: boolean };

/** Always the same id for the same text, as git does. */
function idOf(text: string): string {
  let id = "";
  for (let part = 0; id.length < 40; part++) {
    let hash = 2166136261 ^ part;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    id += (hash >>> 0).toString(16).padStart(8, "0");
  }
  return id.slice(0, 40);
}

const texts: Record<string, string> = {
  "README.md": "# Harbor API\n\nThe service behind the harbor.\n",
  "package.json": '{\n  "name": "harbor-api",\n  "version": "2.4.0"\n}\n',
  "src/server.ts": 'import { limit } from "./limits";\n\nexport const server = limit(200);\n',
  "src/limits.ts": "export const limit = (perSecond: number) => perSecond;\n",
};
const names = Object.keys(texts);

interface State {
  replacements: Replacement[];
  /** Raw texts written by the user, by id. */
  written: Map<string, { kind: ObjectKind; text: string }>;
  refs: Map<string, { oid: string; symbolicTarget: string | null }>;
  format: RefFormat;
}
const states = new WeakMap<MockRepo, State>();
function stateOf(repoId: RepoId): State {
  const repo = openRepo(repoId);
  const known = states.get(repo) ?? {
    replacements: [],
    written: new Map(),
    refs: new Map([
      ["refs/remotes/origin/HEAD", { oid: headOid(repo), symbolicTarget: "refs/remotes/origin/main" }],
    ]),
    format: "files" as const,
  };
  states.set(repo, known);
  return known;
}

const actor = ({ name, email, time }: Person): ObjectActor => ({ name, email, time, offset: "+0200" });
const entry = (name: string, content: string): ObjectTreeEntry => ({
  mode: "100644",
  kind: "blob",
  oid: idOf(content),
  size: content.length,
  name,
});

/** The folder of a commit: the same few files everywhere, in one folder and at the top. */
const folder: ObjectTreeEntry[] = names
  .filter((name) => name.startsWith("src/"))
  .map((name) => entry(name.slice(4), texts[name] as string));
const top: ObjectTreeEntry[] = [
  ...names.filter((name) => !name.includes("/")).map((name) => entry(name, texts[name] as string)),
  { mode: "040000", kind: "tree", oid: idOf("tree src"), size: null, name: "src" },
];
const topId = idOf("tree top");

function objectOf(repoId: RepoId, revision: string): ObjectDetail {
  const tree = (oid: string, entries: ObjectTreeEntry[]): ObjectDetail => ({
    oid,
    kind: "tree",
    size: entries.length * 36,
    content: { type: "tree", entries },
  });
  const blob = (oid: string, text: string): ObjectDetail => ({
    oid,
    kind: "blob",
    size: text.length,
    content: { type: "blob", isBinary: false, text, truncated: false },
  });
  const written = stateOf(repoId).written.get(revision);
  if (written?.kind === "blob") return blob(revision, written.text);
  if (revision === topId || revision.endsWith("^{tree}")) return tree(topId, top);
  if (revision === idOf("tree src")) return tree(revision, folder);
  const [, path] = /^[^:]*:(.+)$/.exec(revision) ?? [];
  const text = path ? texts[path] : Object.values(texts).find((content) => idOf(content) === revision);
  if (text !== undefined) return blob(idOf(text), text);
  const commit = resolve(openRepo(repoId), revision);
  return {
    oid: commit.oid,
    kind: "commit",
    size: 240 + commit.subject.length,
    content: {
      type: "commit",
      tree: topId,
      parents: commit.parents,
      author: actor(commit.author),
      committer: actor(commit.committer),
      isSigned: false,
      message: `${messageOf(commit)}\n`,
    },
  };
}

function rawOf(repoId: RepoId, revision: string): string {
  const { content } = objectOf(repoId, revision);
  if (content.type === "blob") return content.text;
  if (content.type !== "commit") throw mockError("invalidInput", "a tree cannot be edited as text");
  const line = (who: ObjectActor | null) => who && `${who.name} <${who.email}> ${who.time} ${who.offset}`;
  return [
    `tree ${content.tree}`,
    ...content.parents.map((oid) => `parent ${oid}`),
    `author ${line(content.author)}`,
    `committer ${line(content.committer)}`,
    "",
    content.message,
  ].join("\n");
}

function refsOf(repoId: RepoId): InspectedRef[] {
  const repo = openRepo(repoId);
  const { branches, tags } = repo;
  const plain = (name: string, oid: string): InspectedRef => ({
    name,
    oid,
    kind: "commit",
    symbolicTarget: null,
    peeled: null,
  });
  return [
    ...[...branches.local, ...branches.remote].map(({ fullName, tip }) => plain(fullName, tip.oid)),
    ...tags.map(({ fullName, target }) => plain(fullName, target)),
    ...[...stateOf(repoId).refs].map(([name, ref]) => ({ ...plain(name, ref.oid), ...ref })),
    ...stateOf(repoId).replacements.map(({ original, replacement }) =>
      plain(`refs/replace/${original}`, replacement),
    ),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

function restorable(repoId: RepoId, operation: string, detail: string | null = null): void {
  const state = stateOf(repoId);
  const read = () => ({ replacements: state.replacements, refs: state.refs });
  takeRestorePoint(
    repoId,
    operation,
    detail,
    restoring(read, (saved) => Object.assign(state, saved)),
  );
}

const isConfirmed = (confirmed: boolean | undefined, what: string) => {
  if (!confirmed) throw mockError("confirmationRequired", `${what} cannot be undone`);
};
const isSymbolic = (repoId: RepoId, name: string) => Boolean(stateOf(repoId).refs.get(name)?.symbolicTarget);

function replaceWith(
  { repoId, object, force }: Target & { object: string; force: boolean },
  operation: string,
  replacement: string,
  kind: ObjectKind,
): void {
  const state = stateOf(repoId);
  const { oid } = objectOf(repoId, object);
  if (state.replacements.some(({ original }) => original === oid) && !force) {
    throw mockError("alreadyExists", `error: replace ref '${oid}' already exists`);
  }
  restorable(repoId, operation, oid);
  state.replacements = [
    ...state.replacements.filter(({ original }) => original !== oid),
    { original: oid, replacement, kind },
  ];
  logCommand(repoId, ["replace", oid, replacement]);
  changed(repoId, "refs");
}

export const mockHandlers: MockHandlers = {
  plumbing_object: ({ repoId, revision }: Target & { revision: string }) => objectOf(repoId, revision),
  plumbing_object_text: ({ repoId, revision }: Target & { revision: string }) => rawOf(repoId, revision),
  plumbing_evaluate: ({ repoId, revision }: Target & { revision: string }): RevisionEvaluation => {
    const { oid, kind } = objectOf(repoId, revision);
    const fullRef =
      revision === "HEAD"
        ? (openRepo(repoId).branches.local.find(({ isHead }) => isHead)?.fullName ?? null)
        : (refsOf(repoId).find(({ name }) => name === revision || name === `refs/heads/${revision}`)?.name ??
          null);
    return { oid, shortOid: oid.slice(0, 7), kind, fullRef };
  },
  plumbing_refs: ({ repoId }: Target) => refsOf(repoId),
  plumbing_index_entries: ({ repoId }: Target): IndexEntry[] => {
    const plain = { stage: 0, assumeUnchanged: false, skipWorktree: false, intentToAdd: false };
    const conflicts = new Set(
      openRepo(repoId)
        .files.filter(({ conflict }) => conflict)
        .map(({ path }) => path),
    );
    return [...new Set([...names, ...openRepo(repoId).files.map(({ path }) => path)])]
      .sort()
      .flatMap((path): IndexEntry[] => {
        const base = { ...plain, path, mode: "100644", oid: idOf(texts[path] ?? path) };
        return conflicts.has(path) ? [1, 2, 3].map((stage) => ({ ...base, stage })) : [base];
      });
  },
  plumbing_update_ref: ({
    repoId,
    name,
    target,
    expected,
    confirmed,
  }: Target & Confirmed & { name: string; target: string; expected: ExpectedRef }) => {
    if (isSymbolic(repoId, name)) isConfirmed(confirmed, "changing a symbolic ref");
    const known = refsOf(repoId).find((ref) => ref.name === name);
    if (expected.type === "absent" ? known : expected.type === "at" && known?.oid !== expected.oid) {
      throw mockError("unknown", `cannot lock ref '${name}'`);
    }
    const { oid } = resolve(openRepo(repoId), target);
    restorable(repoId, "updateRef", name);
    const branch = openRepo(repoId).branches.local.find(({ fullName }) => fullName === name);
    if (branch) branch.tip = { ...branch.tip, oid, subject: resolve(openRepo(repoId), oid).subject };
    else stateOf(repoId).refs.set(name, { oid, symbolicTarget: null });
    logCommand(repoId, ["update-ref", name, oid]);
    changed(repoId, "refs", "status");
  },
  plumbing_delete_ref: ({ repoId, name, confirmed }: Target & Confirmed & { name: string }) => {
    if (isSymbolic(repoId, name)) isConfirmed(confirmed, "changing a symbolic ref");
    restorable(repoId, "deleteRef", name);
    const repo = openRepo(repoId);
    stateOf(repoId).refs.delete(name);
    repo.branches.local = repo.branches.local.filter(({ fullName }) => fullName !== name);
    repo.branches.remote = repo.branches.remote.filter(({ fullName }) => fullName !== name);
    logCommand(repoId, ["update-ref", "-d", name]);
    changed(repoId, "refs");
  },
  plumbing_symbolic_ref: ({ repoId, name }: Target & { name: string }) =>
    name === "HEAD"
      ? (openRepo(repoId).branches.local.find(({ isHead }) => isHead)?.fullName ?? null)
      : (stateOf(repoId).refs.get(name)?.symbolicTarget ?? null),
  plumbing_set_symbolic_ref: ({
    repoId,
    name,
    target,
    confirmed,
  }: Target & Confirmed & { name: string; target: string }) => {
    if (name === "HEAD") {
      restorable(repoId, "setSymbolicRef", name);
      for (const branch of openRepo(repoId).branches.local) branch.isHead = branch.fullName === target;
    } else {
      if (isSymbolic(repoId, name)) isConfirmed(confirmed, "changing a symbolic ref");
      const oid = resolve(openRepo(repoId), target).oid;
      stateOf(repoId).refs.set(name, { oid, symbolicTarget: target });
    }
    logCommand(repoId, ["symbolic-ref", name, target]);
    changed(repoId, "refs", "status");
  },
  plumbing_delete_symbolic_ref: ({ repoId, name, confirmed }: Target & Confirmed & { name: string }) => {
    isConfirmed(confirmed, "deleting a symbolic ref");
    stateOf(repoId).refs.delete(name);
    changed(repoId, "refs");
  },
  plumbing_ref_format: ({ repoId }: Target) => stateOf(repoId).format,
  plumbing_migrate_ref_format: ({
    repoId,
    format,
    dryRun,
    confirmed,
  }: Target & Confirmed & { format: RefFormat; dryRun: boolean }) => {
    if (!dryRun) {
      isConfirmed(confirmed, "converting the storage of refs");
      stateOf(repoId).format = format;
      changed(repoId, "config", "refs");
    }
    logCommand(repoId, ["refs", "migrate", `--ref-format=${format}`, ...(dryRun ? ["--dry-run"] : [])]);
    return "";
  },

  replace_list: ({ repoId }: Target) => [...stateOf(repoId).replacements],
  replace_create: ({
    replacement,
    ...target
  }: Target & { object: string; replacement: string; force: boolean }) => {
    const { oid, kind } = objectOf(target.repoId, replacement);
    replaceWith(target, "replaceCreate", oid, kind);
  },
  replace_graft: ({
    repoId,
    commit,
    parents,
    force,
  }: Target & { commit: string; parents: string[]; force: boolean }) => {
    const ids = parents.map((parent) => resolve(openRepo(repoId), parent).oid);
    replaceWith(
      { repoId, object: commit, force },
      "replaceGraft",
      idOf(`graft ${commit} ${ids.join(" ")}`),
      "commit",
    );
  },
  replace_edit: ({ content, ...target }: Target & { object: string; content: string; force: boolean }) => {
    const { kind } = objectOf(target.repoId, target.object);
    const oid = idOf(content);
    stateOf(target.repoId).written.set(oid, { kind, text: content });
    replaceWith(target, "replaceEdit", oid, kind);
    return oid;
  },
  replace_delete: ({ repoId, original }: Target & { original: string }) => {
    const state = stateOf(repoId);
    restorable(repoId, "replaceDelete", original);
    state.replacements = state.replacements.filter((item) => item.original !== original);
    logCommand(repoId, ["replace", "--delete", original]);
    changed(repoId, "refs");
  },
  replace_convert_grafts: ({ repoId }: Target) => {
    restorable(repoId, "replaceConvertGrafts");
    logCommand(repoId, ["replace", "--convert-graft-file"]);
  },
};
