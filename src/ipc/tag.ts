import type { CreateTagOptions } from "@/bindings/CreateTagOptions";
import type { TagDetail } from "@/bindings/TagDetail";
import type { TagVerification } from "@/bindings/TagVerification";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId, Tag } from "./types";

/** `force` moves a tag that exists, and can be undone. */
export const createTag = (repoId: RepoId, opId: string, name: string, options: CreateTagOptions) =>
  call<void>("tag_create", { repoId, name, options, opId });
export const deleteTag = (repoId: RepoId, name: string) => call<void>("tag_delete", { repoId, name });
export const getTag = (repoId: RepoId, name: string) => call<TagDetail>("tag_detail", { repoId, name });
export const verifyTag = (repoId: RepoId, name: string) =>
  call<TagVerification>("tag_verify", { repoId, name });

export const useTag = (repoId: RepoId, name: string, enabled = true) =>
  useRepoQuery(repoId, "refs", ["tag", name], () => getTag(repoId, name), { enabled });
export const useTagVerification = (repoId: RepoId, name: string) =>
  useRepoQuery(repoId, "refs", ["tagVerification", name], () => verifyTag(repoId, name));

/** What a server announces for a tag: its own object when it is annotated, the commit otherwise. */
export const tagOid = (tag: Tag): string => tag.annotation?.oid ?? tag.target;
