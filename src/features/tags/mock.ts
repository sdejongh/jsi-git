import type { CreateTagOptions } from "@/bindings/CreateTagOptions";
import type { PushedRef } from "@/bindings/PushedRef";
import type { PushResult } from "@/bindings/PushResult";
import type { TagDetail } from "@/bindings/TagDetail";
import type { TagVerification } from "@/bindings/TagVerification";
import {
  asOperation,
  logCommand,
  type MockHandlers,
  mockError,
  mockRepo,
  pause,
  playProgress,
} from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import { findCommit, moveLabel, newOid, refsChanged, serverOf } from "@/ipc/mock/refs";
import { restorePoint } from "@/ipc/mock/restore";
import type { RepoId, Tag } from "@/ipc/types";

type Repo = { repoId: RepoId };
type Named = Repo & { name: string };
type OnServer = Repo & { remote: string; names: string[]; opId: string };

/** Messages of the tags made while the mock runs, by the id of the tag object. */
const messages = new Map<string, string>();

function tagOf(repo: MockRepo, name: string): Tag {
  const tag = repo.tags.find((item) => item.name === name);
  if (!tag) throw mockError("revisionNotFound", `error: tag '${name}' not found.`);
  return tag;
}

function detail({ repoId, name }: Named): TagDetail {
  const { target, annotation, subject, time } = tagOf(mockRepo(repoId), name);
  const body =
    "- Rate limits by API key\n- Invoices can be exported as CSV\n- Sessions no longer expire early";
  return {
    name,
    oid: annotation?.oid ?? target,
    target,
    targetType: "commit",
    annotation: annotation && {
      taggerName: annotation.taggerName,
      taggerEmail: `${annotation.taggerName.split(" ")[0]?.toLowerCase()}@example.org`,
      time,
      message: messages.get(annotation.oid) ?? `${subject}\n\n${body}\n`,
      isSigned: annotation.isSigned,
    },
  };
}

function create({ repoId, name, options }: Named & { options: CreateTagOptions | null }): void {
  const repo = mockRepo(repoId);
  const known = repo.tags.find((tag) => tag.name === name);
  if (known && !options?.force) throw mockError("alreadyExists", `fatal: tag '${name}' already exists`);
  const commit = findCommit(repo, options?.target ?? "HEAD");
  if (options?.force) restorePoint(repo, "tagCreate", name);
  const kind = options?.kind ?? { type: "lightweight" };
  const oid = newOid();
  if (kind.type !== "lightweight") messages.set(oid, kind.message);
  const tag: Tag = {
    name,
    fullName: `refs/tags/${name}`,
    target: commit.oid,
    annotation:
      kind.type === "lightweight"
        ? null
        : { oid, taggerName: "Robin Mercier", isSigned: kind.type === "signed" },
    subject: kind.type === "lightweight" ? commit.subject : (kind.message.split("\n")[0] ?? ""),
    time: kind.type === "lightweight" ? commit.committer.time : Math.floor(Date.now() / 1000),
  };
  repo.tags = [tag, ...repo.tags.filter((item) => item !== known)];
  moveLabel(repo, "tag", name, commit.oid);
  logCommand(repoId, [
    "tag",
    ...(options?.force ? ["--force"] : []),
    ...(kind.type === "lightweight" ? [] : [kind.type === "signed" ? "--sign" : "--annotate"]),
    name,
    commit.oid,
  ]);
  refsChanged(repoId);
}

function verify({ repoId, name }: Named): TagVerification {
  const tag = tagOf(mockRepo(repoId), name);
  if (!tag.annotation?.isSigned) return { status: "unsigned", signer: null, key: null, output: "" };
  const key = tag.annotation.oid.slice(0, 16).toUpperCase();
  const isKnown = tag.annotation.taggerName !== "Renovate";
  return {
    status: isKnown ? "good" : "unknownKey",
    signer: isKnown ? tag.annotation.taggerName : null,
    key,
    output: `gpg: Signature made with RSA key ${key}\n${isKnown ? "gpg: Good signature" : "gpg: Can't check signature: No public key"}`,
  };
}

async function push({
  repoId,
  remote,
  names,
  force,
  opId,
}: OnServer & { force: boolean }): Promise<PushResult> {
  const repo = mockRepo(repoId);
  const server = serverOf(repo, remote);
  await playProgress(opId, repoId, ["Writing objects"], 700);
  const refs = names.map((name): PushedRef => {
    const { fullName, target } = tagOf(repo, name);
    const old = server.get(fullName);
    const status =
      old === undefined ? "created" : old === target ? "upToDate" : force ? "forced" : "alreadyExists";
    if (status !== "alreadyExists") server.set(fullName, target);
    const summary = status === "alreadyExists" ? "[rejected] (already exists)" : "[new tag]";
    return { url: remote, source: fullName, destination: fullName, status, summary };
  });
  logCommand(repoId, ["push", ...(force ? ["--force"] : []), remote, ...refs.map((ref) => ref.destination)]);
  return { success: refs.every((ref) => ref.status !== "alreadyExists"), refs, messages: "" };
}

async function removeRemote({ repoId, remote, names }: OnServer): Promise<PushResult> {
  const server = serverOf(mockRepo(repoId), remote);
  await pause(400);
  const refs = names.map((name): PushedRef => {
    const destination = `refs/tags/${name}`;
    const had = server.delete(destination);
    const status = had ? "deleted" : "rejected";
    return { url: remote, source: null, destination, status, summary: had ? "[deleted]" : "[rejected]" };
  });
  logCommand(repoId, ["push", "--delete", remote, ...refs.map((ref) => ref.destination)]);
  return { success: refs.every((ref) => ref.status === "deleted"), refs, messages: "" };
}

export const mockHandlers: MockHandlers = {
  tag_detail: detail,
  tag_create: asOperation("tag_create", create),
  tag_delete: ({ repoId, name }: Named) => {
    const repo = mockRepo(repoId);
    const tag = tagOf(repo, name);
    restorePoint(repo, "tagDelete", name);
    repo.tags = repo.tags.filter((item) => item !== tag);
    moveLabel(repo, "tag", name, null);
    logCommand(repoId, ["tag", "--delete", name]);
    refsChanged(repoId);
  },
  tag_verify: async (args: Named) => {
    await pause(250);
    return verify(args);
  },
  tag_push: asOperation("tag_push", push),
  tag_delete_remote: asOperation("tag_delete_remote", removeRemote),
};
