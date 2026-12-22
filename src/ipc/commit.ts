import type { CommitOptions } from "@/bindings/CommitOptions";
import type { CommitResult } from "@/bindings/CommitResult";
import type { ConfigTarget } from "@/bindings/ConfigTarget";
import type { FixupKind } from "@/bindings/FixupKind";
import type { GitIdentity } from "@/bindings/GitIdentity";
import type { MessageTemplate } from "@/bindings/MessageTemplate";
import type { PreparedMessage } from "@/bindings/PreparedMessage";
import type { SigningConfig } from "@/bindings/SigningConfig";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/**
 * Commits, amends, or concludes a merge. Fails with `hookFailed` (what the hook printed is in `stderr`),
 * `identityMissing`, `signingFailed`, `nothingToCommit`...
 */
export const createCommit = (repoId: RepoId, options: CommitOptions, opId: string) =>
  call<CommitResult>("commit_create", { repoId, options, opId });
/** A correction of an older commit, for a later rebase with autosquash. */
export const createFixup = (
  repoId: RepoId,
  target: string,
  kind: FixupKind,
  options: CommitOptions,
  opId: string,
) => call<CommitResult>("commit_fixup", { repoId, target, kind, options, opId });
export const getPreparedMessage = (repoId: RepoId) =>
  call<PreparedMessage | null>("commit_prepared_message", { repoId });
export const getMessageTemplate = (repoId: RepoId) =>
  call<MessageTemplate | null>("commit_message_template", { repoId });
export const getRecentMessages = (repoId: RepoId, count: number, onlyMine: boolean) =>
  call<string[]>("commit_recent_messages", { repoId, count, onlyMine });
export const getSigningConfig = (repoId: RepoId) => call<SigningConfig>("commit_signing_config", { repoId });

export const getIdentity = (repoId: RepoId) => call<GitIdentity>("config_identity", { repoId });
/**
 * Says who commits, for this repository or for all. One setting at a time: `config_set_identity` replaces
 * the whole identity of a scope, signing key included, and what a narrower scope hides is not known here.
 */
export async function setAuthor(
  repoId: RepoId,
  scope: "global" | "local",
  { name, email }: { name: string; email: string },
): Promise<void> {
  const target: ConfigTarget = { type: scope };
  await call<void>("config_set", { repoId, target, key: "user.name", value: name });
  await call<void>("config_set", { repoId, target, key: "user.email", value: email });
}

export const usePreparedMessage = (repoId: RepoId, enabled: boolean) =>
  useRepoQuery(repoId, "operation", ["preparedMessage"], () => getPreparedMessage(repoId), { enabled });
export const useMessageTemplate = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["messageTemplate"], () => getMessageTemplate(repoId));
export const useSigningConfig = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["signing"], () => getSigningConfig(repoId));
export const useIdentity = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["identity"], () => getIdentity(repoId));
/** Previous messages of the branch, to start from one. */
export const useRecentMessages = (repoId: RepoId, count: number, onlyMine: boolean) =>
  useRepoQuery(repoId, "refs", ["recentMessages", count, onlyMine], () =>
    getRecentMessages(repoId, count, onlyMine),
  );
