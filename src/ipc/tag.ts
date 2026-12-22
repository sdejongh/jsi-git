import type { CreateTagOptions } from "@/bindings/CreateTagOptions";
import type { PushResult } from "@/bindings/PushResult";
import type { TagDetail } from "@/bindings/TagDetail";
import type { TagVerification } from "@/bindings/TagVerification";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId, Tag } from "./types";

/** `force` moves a tag that exists, and can be undone. */
export const createTag = (repoId: RepoId, opId: string, name: string, options: CreateTagOptions) =>
  call<void>("tag_create", { repoId, name, options, opId });
export const deleteTag = (repoId: RepoId, name: string) => call<void>("tag_delete", { repoId, name });
/** `force` replaces a tag of the server. A refusal is a result: look at `success`. */
export const pushTags = (repoId: RepoId, opId: string, remote: string, names: string[], force: boolean) =>
  call<PushResult>("tag_push", { repoId, remote, names, force, opId });
export const deleteRemoteTags = (repoId: RepoId, opId: string, remote: string, names: string[]) =>
  call<PushResult>("tag_delete_remote", { repoId, remote, names, opId });
export const getTag = (repoId: RepoId, name: string) => call<TagDetail>("tag_detail", { repoId, name });
export const verifyTag = (repoId: RepoId, name: string) =>
  call<TagVerification>("tag_verify", { repoId, name });

export const useTag = (repoId: RepoId, name: string) =>
  useRepoQuery(repoId, "refs", ["tag", name], () => getTag(repoId, name));
export const useTagVerification = (repoId: RepoId, name: string, enabled: boolean) =>
  useRepoQuery(repoId, "refs", ["tagVerification", name], () => verifyTag(repoId, name), { enabled });

/** What a server announces for a tag: its own object when it is annotated, the commit otherwise. */
export const tagOid = (tag: Tag): string => tag.annotation?.oid ?? tag.target;
