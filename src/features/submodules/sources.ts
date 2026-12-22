import type { SubtreeSource } from "@/ipc/subtree";
import type { RepoId } from "@/ipc/types";
import { createPreferences } from "@/stores/settings";

type Source = Pick<SubtreeSource, "repository" | "reference">;

/** Git does not record where a subtree comes from: the last address used is proposed again. */
const preferences = createPreferences<Record<string, Source>>("submodules.sources", {});
const keyOf = (repoId: RepoId, prefix: string) => `${repoId}:${prefix}`;

export const useSource = (repoId: RepoId, prefix: string): Source | undefined =>
  preferences.use()[keyOf(repoId, prefix)];

export const sourceOf = (repoId: RepoId, prefix: string): Source | undefined =>
  preferences.get()[keyOf(repoId, prefix)];

/** An address with a name and a password in it stays out of the settings file. */
export function rememberSource(repoId: RepoId, { prefix, repository, reference }: SubtreeSource): void {
  if (/^\w[\w+.-]*:\/\/[^/@]*@/.test(repository) && !/^ssh:/.test(repository)) return;
  preferences.set({ [keyOf(repoId, prefix)]: { repository, reference } });
}
