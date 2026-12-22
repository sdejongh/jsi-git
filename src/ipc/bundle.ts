import type { BundleContent } from "@/bindings/BundleContent";
import type { BundleInfo } from "@/bindings/BundleInfo";
import type { BundleRefspec } from "@/bindings/BundleRefspec";
import { call } from "./client";
import type { RepoId } from "./types";

/** `confirmed` is needed to replace a file that exists. */
export const createBundle = (
  repoId: RepoId,
  opId: string,
  file: string,
  content: BundleContent,
  confirmed: boolean,
) => call<void>("bundle_create", { repoId, file, content, confirmed, opId });
/** What the file holds, and whether this repository has what it builds on. */
export const verifyBundle = (repoId: RepoId, file: string) =>
  call<BundleInfo>("bundle_verify", { repoId, file });
export const fetchBundle = (repoId: RepoId, opId: string, file: string, refspecs: BundleRefspec[]) =>
  call<void>("bundle_fetch", { repoId, file, refspecs, opId });
