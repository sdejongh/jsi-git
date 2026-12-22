import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type { AuthorStatistics } from "@/bindings/AuthorStatistics";
import type { BranchComparison } from "@/bindings/BranchComparison";
import type { CommitDetail } from "@/bindings/CommitDetail";
import type { CommitSignature } from "@/bindings/CommitSignature";
import type { DiffOptions } from "@/bindings/DiffOptions";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileChange } from "@/bindings/FileChange";
import type { FileDiff } from "@/bindings/FileDiff";
import type { FileHistoryOptions } from "@/bindings/FileHistoryOptions";
import type { FileHistoryPage } from "@/bindings/FileHistoryPage";
import type { HistoryPage } from "@/bindings/HistoryPage";
import type { LineRange } from "@/bindings/LineRange";
import type { LineRevision } from "@/bindings/LineRevision";
import type { LogQuery } from "@/bindings/LogQuery";
import type { ShortlogOptions } from "@/bindings/ShortlogOptions";
import type { StashEntry } from "@/bindings/StashEntry";
import { call } from "./client";
import { normalizeError } from "./errors";
import { queryClient, repoKey, useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/** Rows asked for at a time. */
export const logPageSize = 500;

export const getLogPage = (repoId: RepoId, query: LogQuery, cursor: string | null, limit = logPageSize) =>
  call<HistoryPage>("history_page", { repoId, query, cursor, limit });
export const getCommit = (repoId: RepoId, revision: string) =>
  call<CommitDetail>("history_commit", { repoId, revision });
export const getSignatures = (repoId: RepoId, revisions: string[]) =>
  call<CommitSignature[]>("history_signatures", { repoId, revisions });
export const getDiffFiles = (repoId: RepoId, target: DiffTarget) =>
  call<FileChange[]>("diff_files", { repoId, target });
export const getHistoryDiff = (
  repoId: RepoId,
  target: DiffTarget,
  path: string,
  originalPath: string | null,
  options: DiffOptions = {},
) => call<FileDiff | null>("diff_file", { repoId, target, path, originalPath, options });
export const getFileHistory = (repoId: RepoId, path: string, options: FileHistoryOptions) =>
  call<FileHistoryPage>("history_file", { repoId, path, options });
export const getLineHistory = (repoId: RepoId, path: string, range: LineRange, revision: string | null) =>
  call<LineRevision[]>("history_lines", { repoId, path, range, revision, limit: null });
export const getShortlog = (repoId: RepoId, options: ShortlogOptions) =>
  call<AuthorStatistics[]>("history_shortlog", { repoId, options });
export const compareRevisions = (repoId: RepoId, left: string, right: string) =>
  call<BranchComparison>("branch_compare", { repoId, left, right });
export const getLogStashes = (repoId: RepoId) => call<StashEntry[]>("stash_list", { repoId });

/** The history, read one page at a time. The cursor is opaque: it goes back as it came. */
export const useLog = (repoId: RepoId, query: LogQuery) =>
  useInfiniteQuery({
    queryKey: repoKey(repoId, "refs", "log", query),
    queryFn: async ({ pageParam, queryKey }) => {
      try {
        return await getLogPage(repoId, query, pageParam);
      } catch (error) {
        // The backend only keeps recent cursors: with an older one, the history is read from the start.
        if (pageParam !== null && normalizeError(error).kind === "staleDiff") {
          setTimeout(() => void queryClient.resetQueries({ queryKey, exact: true }));
        }
        throw error;
      }
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    // The previous results stay on screen while a new filter is read.
    placeholderData: keepPreviousData,
  });

export const useCommit = (repoId: RepoId, revision: string | null) =>
  useRepoQuery(repoId, "refs", ["commit", revision], () => getCommit(repoId, revision as string), {
    enabled: revision !== null,
  });
export const useSignature = (repoId: RepoId, oid: string) =>
  useRepoQuery(repoId, "refs", ["signature", oid], () => getSignatures(repoId, [oid]));
export const useDiffFiles = (repoId: RepoId, target: DiffTarget) =>
  useRepoQuery(repoId, "refs", ["diffFiles", target], () => getDiffFiles(repoId, target));
export const useHistoryDiff = (
  repoId: RepoId,
  target: DiffTarget,
  path: string,
  originalPath: string | null,
  options: DiffOptions = {},
) =>
  useRepoQuery(repoId, "refs", ["diff", target, path, options], () =>
    getHistoryDiff(repoId, target, path, originalPath, options),
  );
export const useComparison = (repoId: RepoId, left: string, right: string) =>
  useRepoQuery(repoId, "refs", ["compare", left, right], () => compareRevisions(repoId, left, right));
export const useShortlog = (repoId: RepoId, options: ShortlogOptions) =>
  useRepoQuery(repoId, "refs", ["shortlog", options], () => getShortlog(repoId, options));
export const useLogStashes = (repoId: RepoId, enabled = true) =>
  useRepoQuery(repoId, "stash", ["logStashes"], () => getLogStashes(repoId), { enabled });

const fileHistorySize = 200;

/** The commits that changed a file, following renames, read one page at a time. */
export const useFileHistory = (repoId: RepoId, path: string, revision: string | undefined) =>
  useInfiniteQuery({
    queryKey: repoKey(repoId, "refs", "fileHistory", path, revision ?? null),
    queryFn: ({ pageParam }) =>
      getFileHistory(repoId, path, { revision, skip: pageParam, limit: fileHistorySize }),
    initialPageParam: 0,
    getNextPageParam: (page, pages) =>
      page.hasMore ? pages.reduce((sum, item) => sum + item.entries.length, 0) : null,
  });
export const useLineHistory = (
  repoId: RepoId,
  path: string,
  range: LineRange | null,
  revision: string | undefined,
) =>
  useRepoQuery(
    repoId,
    "refs",
    ["lineHistory", path, range, revision ?? null],
    () => getLineHistory(repoId, path, range as LineRange, revision ?? null),
    { enabled: range !== null },
  );
