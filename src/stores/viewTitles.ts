import { create } from "zustand";
import type { I18nKey } from "@/i18n";
import type { RepoId } from "@/ipc/types";

/** Titles of views that depend on the repository: GitLab has merge requests, not pull requests. */
export const useViewTitles = create<Record<`${RepoId}/${string}`, I18nKey | undefined>>(() => ({}));

export function setViewTitle(repoId: RepoId, viewId: string, title: I18nKey | undefined): void {
  const key = `${repoId}/${viewId}` as const;
  if (useViewTitles.getState()[key] !== title) useViewTitles.setState({ [key]: title });
}
