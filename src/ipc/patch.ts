import type { AmOptions } from "@/bindings/AmOptions";
import type { AmOutcome } from "@/bindings/AmOutcome";
import type { ApplyOptions } from "@/bindings/ApplyOptions";
import type { ApplyOutcome } from "@/bindings/ApplyOutcome";
import type { EmailPreview } from "@/bindings/EmailPreview";
import type { EmailRequest } from "@/bindings/EmailRequest";
import type { FormatPatchOptions } from "@/bindings/FormatPatchOptions";
import type { PatchCheck } from "@/bindings/PatchCheck";
import type { PatchSelection } from "@/bindings/PatchSelection";
import type { PatchSource } from "@/bindings/PatchSource";
import type { PullRequestText } from "@/bindings/PullRequestText";
import type { QuiltImportOptions } from "@/bindings/QuiltImportOptions";
import { call } from "./client";
import type { RepoId } from "./types";

/** Writes one file per commit, replacing those of the same names. Returns their paths. */
export const formatPatches = (
  repoId: RepoId,
  selection: PatchSelection,
  directory: string,
  options: FormatPatchOptions,
  opId: string,
) => call<string[]>("patch_format", { repoId, selection, directory, options, opId });
/** What a patch touches, and whether it applies. Changes nothing. */
export const checkPatch = (repoId: RepoId, source: PatchSource, options: ApplyOptions) =>
  call<PatchCheck>("patch_check", { repoId, source, options });
/** Changes the files, without committing. */
export const applyPatch = (repoId: RepoId, source: PatchSource, options: ApplyOptions, opId: string) =>
  call<ApplyOutcome>("patch_apply", { repoId, source, options, opId });
/** Makes a commit of each mail. */
export const applyMailbox = (repoId: RepoId, source: PatchSource, options: AmOptions, opId: string) =>
  call<AmOutcome>("am_apply", { repoId, source, options, opId });
/** The text asking someone to pull. Contacts `url` to check that the commits are there. */
export const describePullRequest = (
  repoId: RepoId,
  start: string,
  url: string,
  end: string | null,
  opId: string,
) => call<PullRequestText>("patch_request_pull", { repoId, start, url, end, opId });
/** Sends nothing: says who would receive what. */
export const previewEmail = (repoId: RepoId, request: EmailRequest, opId: string) =>
  call<EmailPreview>("patch_email_preview", { repoId, request, opId });
/** Sends. `confirmation` is that of the preview the user accepted. */
export const sendEmail = (
  repoId: RepoId,
  request: EmailRequest,
  confirmation: string,
  confirmed: boolean,
  opId: string,
) => call<string>("patch_email_send", { repoId, request, confirmation, confirmed, opId });
/** Puts patches in the drafts folder of the mail server. */
export const sendToDrafts = (repoId: RepoId, patches: string[], confirmed: boolean, opId: string) =>
  call<void>("patch_imap_send", { repoId, patches, confirmed, opId });
/** Commits a quilt series. With `dryRun` in the options, only says what it would do. */
export const importQuilt = (repoId: RepoId, options: QuiltImportOptions, opId: string) =>
  call<string>("patch_quiltimport", { repoId, options, opId });
