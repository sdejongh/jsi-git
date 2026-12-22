import { useInfiniteQuery } from "@tanstack/react-query";
import { call } from "./client";
import { repoKey, useRepoQuery } from "./queries";
import type { CommitDetail, LogPage, RepoId } from "./types";

export const getLogPage = (repoId: RepoId, cursor: string | null) =>
  call<LogPage>("history_page", { repoId, cursor });
export const getCommit = (repoId: RepoId, sha: string) =>
  call<CommitDetail>("history_commit", { repoId, sha });

export const useLog = (repoId: RepoId) =>
  useInfiniteQuery({
    queryKey: repoKey(repoId, "refs", "log"),
    queryFn: ({ pageParam }) => getLogPage(repoId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.cursor,
  });

export const useCommit = (repoId: RepoId, sha: string | null) =>
  useRepoQuery(repoId, "refs", ["commit", sha], () => getCommit(repoId, sha as string), {
    enabled: sha !== null,
  });
