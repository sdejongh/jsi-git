import type { Commit } from "@/bindings/Commit";
import type { CommitOptions } from "@/bindings/CommitOptions";
import type { CommitResult } from "@/bindings/CommitResult";
import type { ConfigTarget } from "@/bindings/ConfigTarget";
import type { DiffHunk } from "@/bindings/DiffHunk";
import type { FileChange } from "@/bindings/FileChange";
import type { FixupKind } from "@/bindings/FixupKind";
import type { GitIdentity } from "@/bindings/GitIdentity";
import type { IdentityProfile } from "@/bindings/IdentityProfile";
import type { IdentityValue } from "@/bindings/IdentityValue";
import type { MessageTemplate } from "@/bindings/MessageTemplate";
import type { SigningConfig } from "@/bindings/SigningConfig";
import { changed, logCommand, type MockHandlers, mockError, mockRepo, pause } from "@/ipc/mock";
import { bodyOf, createOid, createRandom, filesOf, hunksOf, recordCommit } from "@/ipc/mock/history";
import { restorePoint, setCommits, sync, takeStaged, treeOf } from "@/ipc/mock/worktree";
import type { RepoId } from "@/ipc/types";

/**
 * Each repository shows another situation: harbor-api signs with SSH, jsi-git has a template, dotfiles has no
 * identity, and the thesis a signing key that is gone. A summary that starts with "wip" is refused by a hook.
 */
const nameOf = (repoId: RepoId) => mockRepo(repoId).summary.name;

/* ---------------------------------------------------------------- identity */

type Repo = ReturnType<typeof mockRepo>;
interface Identity {
  global: IdentityProfile;
  local: IdentityProfile;
}
const identities = new WeakMap<Repo, Identity>();
function identityOf(repoId: RepoId): Identity {
  const repo = mockRepo(repoId);
  let own = identities.get(repo);
  if (!own) {
    const isUnknown = repo.summary.name === "dotfiles";
    own = {
      global: isUnknown ? {} : { name: "Robin Mercier", email: "robin@example.org" },
      local: repo.summary.name === "harbor-api" ? { signingKey: "~/.ssh/id_ed25519.pub" } : {},
    };
    identities.set(repo, own);
  }
  return own;
}

function identity(repoId: RepoId): GitIdentity {
  const { global, local } = identityOf(repoId);
  const read = (key: keyof IdentityProfile): IdentityValue | null => {
    if (local[key] !== undefined) return { value: String(local[key]), scope: "local" };
    return global[key] === undefined ? null : { value: String(global[key]), scope: "global" };
  };
  return {
    name: read("name"),
    email: read("email"),
    signingKey: read("signingKey"),
    signingFormat: read("signingFormat"),
    signCommits: read("signCommits"),
    signTags: read("signTags"),
  };
}

function signingConfig(repoId: RepoId): SigningConfig {
  const isThesis = nameOf(repoId).startsWith("Mémoire");
  const signs = isThesis || nameOf(repoId) === "harbor-api";
  return {
    signsCommits: signs,
    signsTags: false,
    format: signs ? "ssh" : "openPgp",
    key: isThesis ? "/home/robin/.ssh/ancienne_clé.pub" : signs ? "~/.ssh/id_ed25519.pub" : null,
    program: null,
    problem: isThesis ? "keyFileNotFound" : null,
  };
}

/* ----------------------------------------------------------------- commits */

const templateText = `
# Summary: 50 characters at most, in the imperative

Why:

# Lines starting with # are left out.
`;
const template = (repoId: RepoId): MessageTemplate | null =>
  nameOf(repoId) === "jsi-git" ? { text: templateText, commentPrefix: "#" } : null;

const hookOutput = `\u001b[33m[pre-commit]\u001b[0m running 3 checks
\u001b[32m✓\u001b[0m format
\u001b[32m✓\u001b[0m types
\u001b[31m✗\u001b[0m message
  The summary starts with "wip". Finish the work, or keep it in a stash.

pre-commit hook failed (exit code 1)`;

const headOf = (repo: Repo) => repo.commits.find((commit) => commit.refs.some((ref) => ref.isHead)) as Commit;
const messageOf = (commit: Commit) => [commit.subject, bodyOf(commit)].filter(Boolean).join("\n\n");

/** The message as git would record it. */
function finalMessage(repoId: RepoId, options: CommitOptions, inherited: string): string {
  let message = options.message ?? inherited;
  if (options.cleanup === "comments") message = message.replace(/^#.*\n?/gm, "");
  message = message.replace(/\n{3,}/g, "\n\n").trim();
  const { name, email } = identity(repoId);
  const trailers = [
    ...(options.trailers ?? []).map(({ key, value }) => `${key}: ${value}`),
    ...(options.coAuthors ?? []).map((person) => `Co-authored-by: ${person.name} <${person.email}>`),
    ...(options.signoff ? [`Signed-off-by: ${name?.value} <${email?.value}>`] : []),
  ].filter((line) => !message.includes(line));
  return trailers.length === 0 ? message : `${message}\n\n${trailers.join("\n")}`;
}

let count = 0;

async function commit(repoId: RepoId, options: CommitOptions): Promise<CommitResult> {
  const repo = mockRepo(repoId);
  const { summary } = repo;
  // Its restore points are used below.
  treeOf(repo);
  await pause(options.noVerify ? 250 : 700);
  const flags = [options.amend && "--amend", options.noVerify && "--no-verify", "--file=-"].filter(Boolean);
  logCommand(repoId, ["commit", ...(flags as string[])], 240);
  const who = identity(repoId);
  if (!who.name || !who.email) {
    throw mockError("identityMissing", "Author identity unknown\n\n*** Please tell me who you are.");
  }
  if (summary.conflicts > 0) {
    throw mockError("unmergedFiles", "error: Committing is not possible because you have unmerged files.");
  }
  const head = headOf(repo);
  const operation = summary.operation;
  const message = finalMessage(repoId, options, options.amend ? messageOf(head) : "Merge");
  if (message === "") throw mockError("invalidInput", "the message is empty");
  if (!options.noVerify && /^wip\b/i.test(message)) throw mockError("hookFailed", hookOutput);
  const signs = options.signing ? options.signing.type === "always" : signingConfig(repoId).signsCommits;
  if (signs && signingConfig(repoId).problem) {
    throw mockError(
      "signingFailed",
      `error: Couldn't load public key ${signingConfig(repoId).key}: No such file or directory?\n\nfatal: failed to write commit object`,
    );
  }
  const takesFiles = options.content?.type !== "nothing";
  const hasStaged = repo.status.some((entry) => entry.index !== null && entry.index !== "untracked");
  if (!(takesFiles && hasStaged) && !options.amend && !options.allowEmpty) {
    throw mockError("nothingToCommit", "nothing to commit, working tree clean");
  }
  if (options.amend) restorePoint(repoId, `Amend ${head.oid.slice(0, 8)}`);

  const taken = takesFiles ? takeStaged(repoId) : { files: [], hunks: new Map<string, DiffHunk[]>() };
  const oid = createOid(createRandom(Date.now() + ++count));
  const [subject = "", ...rest] = message.split("\n");
  const time = Math.floor(Date.now() / 1000);
  const zone = 0 - new Date().getTimezoneOffset();
  const me = { name: who.name.value, email: who.email.value, time, utcOffset: zone };
  const original = options.amend && !options.resetAuthor ? head.author : me;
  const label = head.refs.filter((ref) => ref.isHead);
  const made: Commit = {
    oid,
    parents: options.amend ? head.parents : [head.oid],
    subject,
    author: { ...original, ...options.author, ...options.authorDate },
    committer: { ...me, ...options.committerDate },
    refs: label,
  };
  if (operation?.kind === "merge" && !options.amend) {
    const other = repo.branches.find((branch) => branch.name === operation.source);
    made.parents = [head.oid, ...(other && other.sha !== head.oid ? [other.sha] : [])];
  }
  // Amending keeps what the commit already had.
  let files: FileChange[] = taken.files;
  const hunks = new Map(taken.hunks);
  if (options.amend) {
    const before = filesOf(head.oid);
    for (const { path } of before) if (!hunks.has(path)) hunks.set(path, hunksOf(head.oid, path));
    files = [
      ...before.filter((file) => !taken.files.some((item) => item.path === file.path)),
      ...taken.files,
    ].sort((a, b) => (a.path < b.path ? -1 : 1));
  }
  recordCommit(oid, { body: rest.join("\n").trim(), files, hunks });
  const others = repo.commits.flatMap((item) => {
    if (item !== head) return [item];
    return options.amend ? [] : [{ ...item, refs: item.refs.filter((ref) => !ref.isHead) }];
  });
  setCommits(repo, [made, ...others]);
  summary.headSha = oid;
  if (summary.upstream !== null) {
    if (!options.amend) summary.ahead++;
    // The commit that was replaced is still on the remote.
    else if (summary.ahead === 0) [summary.ahead, summary.behind] = [1, summary.behind + 1];
  }
  const branch = repo.branches.find((item) => item.current);
  if (branch) {
    Object.assign(branch, { sha: oid, subject, ahead: summary.ahead, behind: summary.behind });
  }
  const isSeries = (operation?.total ?? 1) > 1;
  if (operation && operation.kind !== "rebase" && operation.kind !== "bisect" && !isSeries)
    summary.operation = null;
  sync(repoId, "refs", "operation");
  return { oid, output: "" };
}

export const mockHandlers: MockHandlers = {
  commit_create: ({ repoId, options }: { repoId: RepoId; options?: CommitOptions }) =>
    commit(repoId, options ?? {}),
  commit_fixup: ({
    repoId,
    target,
    kind,
    options = {},
  }: {
    repoId: RepoId;
    target: string;
    kind: FixupKind;
    options?: CommitOptions;
  }) => {
    const repo = mockRepo(repoId);
    const subject = repo.commits.find((item) => item.oid === target)?.subject ?? target;
    const isMessage = kind.type === "amend" || kind.type === "reword";
    const prefix = isMessage ? "amend!" : `${kind.type}!`;
    const body = isMessage ? kind.message : options.message;
    return commit(repoId, {
      ...options,
      message: [`${prefix} ${subject}`, body].filter(Boolean).join("\n\n"),
      ...(kind.type === "reword" && { content: { type: "nothing" }, allowEmpty: true }),
    });
  },
  commit_message_template: ({ repoId }: { repoId: RepoId }) => template(repoId),
  commit_recent_messages: ({
    repoId,
    count: wanted = 20,
    onlyMine,
  }: {
    repoId: RepoId;
    count?: number;
    onlyMine?: boolean;
  }) => {
    const email = identity(repoId).email?.value;
    const messages = mockRepo(repoId)
      .commits.slice(0, 2000)
      .filter((item) => item.parents.length < 2 && (!onlyMine || item.author.email === email))
      .slice(0, wanted)
      .map(messageOf);
    return [...new Set(messages)];
  },
  commit_signing_config: ({ repoId }: { repoId: RepoId }) => signingConfig(repoId),
  config_identity: ({ repoId }: { repoId: RepoId }) => identity(repoId),
  config_set: ({
    repoId,
    target,
    key,
    value,
  }: {
    repoId: RepoId;
    target: ConfigTarget;
    key: string;
    value: string;
  }) => {
    const own = identityOf(repoId)[target.type === "global" ? "global" : "local"];
    if (key === "user.name") own.name = value;
    if (key === "user.email") own.email = value;
    logCommand(repoId, ["config", `--${target.type}`, key, value], 8);
    changed(repoId, "config");
  },
  config_set_identity: ({
    repoId,
    target,
    profile,
  }: {
    repoId: RepoId;
    target: ConfigTarget;
    profile: IdentityProfile;
  }) => {
    const own = identityOf(repoId);
    own[target.type === "global" ? "global" : "local"] = profile;
    logCommand(repoId, ["config", "set", `--${target.type}`, "user.name", profile.name ?? ""], 8);
    changed(repoId, "config");
  },
};
