import {
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import type { CheckedForgeAccount } from "@/bindings/CheckedForgeAccount";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import type { ActionOutcome } from "@/bindings/forge/ActionOutcome";
import type { CiJob } from "@/bindings/forge/CiJob";
import type { CiRun } from "@/bindings/forge/CiRun";
import type { Comment } from "@/bindings/forge/Comment";
import type { Commit } from "@/bindings/forge/Commit";
import type { CommitStatus } from "@/bindings/forge/CommitStatus";
import type { CreatedPullRequest } from "@/bindings/forge/CreatedPullRequest";
import type { DiffComment } from "@/bindings/forge/DiffComment";
import type { ForkOptions } from "@/bindings/forge/ForkOptions";
import type { Issue } from "@/bindings/forge/Issue";
import type { IssueFilter } from "@/bindings/forge/IssueFilter";
import type { Label } from "@/bindings/forge/Label";
import type { Listing } from "@/bindings/forge/Listing";
import type { MergeOptions } from "@/bindings/forge/MergeOptions";
import type { NewIssue } from "@/bindings/forge/NewIssue";
import type { NewPullRequest } from "@/bindings/forge/NewPullRequest";
import type { NewRelease } from "@/bindings/forge/NewRelease";
import type { NewRepository } from "@/bindings/forge/NewRepository";
import type { NewReview } from "@/bindings/forge/NewReview";
import type { Owner } from "@/bindings/forge/Owner";
import type { Page } from "@/bindings/forge/Page";
import type { PlatformKind } from "@/bindings/forge/PlatformKind";
import type { PullRequest } from "@/bindings/forge/PullRequest";
import type { PullRequestFilter } from "@/bindings/forge/PullRequestFilter";
import type { Release } from "@/bindings/forge/Release";
import type { RepoQuery } from "@/bindings/forge/RepoQuery";
import type { RepoRef } from "@/bindings/forge/RepoRef";
import type { Repository } from "@/bindings/forge/Repository";
import type { RerunTarget } from "@/bindings/forge/RerunTarget";
import type { Review } from "@/bindings/forge/Review";
import type { ReviewThread } from "@/bindings/forge/ReviewThread";
import type { RunFilter } from "@/bindings/forge/RunFilter";
import type { Subject } from "@/bindings/forge/Subject";
import type { User } from "@/bindings/forge/User";
import type { HostedRemote } from "@/bindings/HostedRemote";
import type { PullRequestRange } from "@/bindings/PullRequestRange";
import type { PullRequestSource } from "@/bindings/PullRequestSource";
import { call } from "./client";
import { appKey, queryClient, repoKey } from "./queries";
import type { RepoId } from "./types";

/** A repository of a platform, seen by one of the accounts of the user. */
export interface Place {
  accountId: string;
  repo: RepoRef;
}

/* ----------------------------------------------------------------- accounts */

export const listAccounts = () => call<ForgeAccountInfo[]>("forge_accounts");
/** Null when the server is not recognised. */
export const detectPlatform = (webUrl: string, allowInsecureHttp: boolean) =>
  call<PlatformKind | null>("forge_detect", { webUrl, allowInsecureHttp });

export interface NewAccount {
  platform: PlatformKind;
  webUrl: string;
  allowInsecureHttp: boolean;
  token: string;
  useForGit: boolean;
}
/** The token goes to the keyring of the system, and never comes back. */
export const addAccount = ({ platform, webUrl, allowInsecureHttp, token, useForGit }: NewAccount) =>
  call<CheckedForgeAccount>("forge_add_account", { platform, webUrl, allowInsecureHttp, token, useForGit });
export const replaceToken = (accountId: string, token: string) =>
  call<CheckedForgeAccount>("forge_replace_token", { accountId, token });
export const checkAccount = (accountId: string) =>
  call<CheckedForgeAccount>("forge_check_account", { accountId });
export const removeAccount = (accountId: string) => call<void>("forge_remove_account", { accountId });
/** Lets git sign in with the token over HTTPS, or not any more. */
export const setUseForGit = (accountId: string, allowed: boolean) =>
  call<void>("forge_use_for_git", { accountId, allowed });
export const linkHost = (host: string, accountId: string | null) =>
  call<void>("forge_link_host", { host, accountId });
/** Reads the configuration of the repository only: no network. */
export const listHostedRemotes = (repoId: RepoId) => call<HostedRemote[]>("forge_remotes", { repoId });

export const accountsKey = appKey("forgeAccounts");
export const useAccounts = () => useQuery({ queryKey: accountsKey, queryFn: listAccounts });
export const useHostedRemotes = (repoId: RepoId) =>
  useQuery({
    queryKey: repoKey(repoId, "config", "forgeRemotes"),
    queryFn: () => listHostedRemotes(repoId),
  });

/** After an account changed: which one serves a remote may have changed too. */
export async function accountsChanged(accountId?: string): Promise<void> {
  if (accountId) queryClient.removeQueries({ queryKey: ["forge", accountId], type: "inactive" });
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: accountsKey }),
    queryClient.invalidateQueries({ queryKey: appKey("credentials") }),
    queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[2] === "forgeRemotes" }),
    accountId && queryClient.invalidateQueries({ queryKey: ["forge", accountId] }),
  ]);
}

/* ------------------------------------------------------------- repositories */

export const listRepositories = (accountId: string, query: RepoQuery) =>
  call<Page<Repository>>("forge_repositories", { accountId, query });
export const listOwners = (accountId: string) => call<Listing<Owner>>("forge_owners", { accountId });
export const getRepository = ({ accountId, repo }: Place) =>
  call<Repository>("forge_repository", { accountId, repo });
/** `confirmed` is needed for a public one. */
export const createHostedRepository = (accountId: string, created: NewRepository, confirmed: boolean) =>
  call<Repository>("forge_create_repository", { accountId, new: created, confirmed });
export const forkRepository = ({ accountId, repo }: Place, options: ForkOptions) =>
  call<Repository>("forge_fork", { accountId, repo, options });

/* ------------------------------------------------------------ pull requests */

export const listPulls = ({ accountId, repo }: Place, filter: PullRequestFilter) =>
  call<Page<PullRequest>>("forge_pulls", { accountId, repo, filter });
export const getPull = ({ accountId, repo }: Place, number: number) =>
  call<PullRequest>("forge_pull", { accountId, repo, number });
export const listPullCommits = ({ accountId, repo }: Place, number: number) =>
  call<Listing<Commit>>("forge_pull_commits", { accountId, repo, number });
export const listPullThreads = ({ accountId, repo }: Place, number: number) =>
  call<Listing<ReviewThread>>("forge_pull_threads", { accountId, repo, number });
export const listPullReviews = ({ accountId, repo }: Place, number: number) =>
  call<Listing<Review>>("forge_pull_reviews", { accountId, repo, number });
/** Downloads the commits with git, without any branch, and tells which ones to compare. */
export const fetchPull = (repoId: RepoId, remote: string, source: PullRequestSource, opId: string) =>
  call<PullRequestRange>("forge_fetch_pull", { repoId, remote, source, opId });
export const createPull = ({ accountId, repo }: Place, created: NewPullRequest) =>
  call<CreatedPullRequest>("forge_create_pull", { accountId, repo, new: created });
export const commentPull = ({ accountId, repo }: Place, number: number, body: string) =>
  call<void>("forge_comment_pull", { accountId, repo, number, body });
export const commentLine = ({ accountId, repo }: Place, number: number, comment: DiffComment) =>
  call<void>("forge_comment_diff", { accountId, repo, number, comment });
export const replyToThread = ({ accountId, repo }: Place, number: number, threadId: string, body: string) =>
  call<void>("forge_reply", { accountId, repo, number, threadId, body });
export const resolveThread = (
  { accountId, repo }: Place,
  number: number,
  threadId: string,
  resolved: boolean,
) => call<void>("forge_resolve", { accountId, repo, number, threadId, resolved });
export const reviewPull = ({ accountId, repo }: Place, number: number, review: NewReview) =>
  call<ActionOutcome>("forge_review", { accountId, repo, number, review });
/** Call it once the user agreed: nothing here can undo it. */
export const mergePull = ({ accountId, repo }: Place, number: number, options: MergeOptions) =>
  call<ActionOutcome>("forge_merge_pull", { accountId, repo, number, options, confirmed: true });
export const setPullOpen = ({ accountId, repo }: Place, number: number, open: boolean) =>
  call<void>("forge_set_pull_state", { accountId, repo, number, open });

/* ------------------------------------------------------------------- issues */

export const listIssues = ({ accountId, repo }: Place, filter: IssueFilter) =>
  call<Page<Issue>>("forge_issues", { accountId, repo, filter });
export const getIssue = ({ accountId, repo }: Place, number: number) =>
  call<Issue>("forge_issue", { accountId, repo, number });
export const listIssueComments = ({ accountId, repo }: Place, number: number) =>
  call<Listing<Comment>>("forge_issue_comments", { accountId, repo, number });
export const createIssue = ({ accountId, repo }: Place, created: NewIssue) =>
  call<Issue>("forge_create_issue", { accountId, repo, new: created });
export const commentIssue = ({ accountId, repo }: Place, number: number, body: string) =>
  call<void>("forge_comment_issue", { accountId, repo, number, body });
export const setIssueOpen = ({ accountId, repo }: Place, number: number, open: boolean) =>
  call<void>("forge_set_issue_state", { accountId, repo, number, open });
export const listLabels = ({ accountId, repo }: Place) =>
  call<Listing<Label>>("forge_labels", { accountId, repo });
export const listAssignableUsers = ({ accountId, repo }: Place) =>
  call<Listing<User>>("forge_assignable_users", { accountId, repo });
/** Replaces them all. */
export const setLabels = ({ accountId, repo }: Place, subject: Subject, number: number, labels: string[]) =>
  call<void>("forge_set_labels", { accountId, repo, subject, number, labels });
export const setAssignees = (
  { accountId, repo }: Place,
  subject: Subject,
  number: number,
  logins: string[],
) => call<void>("forge_set_assignees", { accountId, repo, subject, number, logins });

/* --------------------------------------------- continuous integration, releases */

export const getCommitStatus = ({ accountId, repo }: Place, sha: string) =>
  call<CommitStatus>("forge_commit_status", { accountId, repo, sha });
export const listRuns = ({ accountId, repo }: Place, filter: RunFilter) =>
  call<Page<CiRun>>("forge_ci_runs", { accountId, repo, filter });
export const listJobs = ({ accountId, repo }: Place, runId: number) =>
  call<Listing<CiJob>>("forge_ci_jobs", { accountId, repo, runId });
export const rerun = ({ accountId, repo }: Place, target: RerunTarget) =>
  call<void>("forge_rerun", { accountId, repo, target });
export const listReleases = ({ accountId, repo }: Place, cursor: string | null) =>
  call<Page<Release>>("forge_releases", { accountId, repo, cursor });
export const createRelease = ({ accountId, repo }: Place, created: NewRelease) =>
  call<Release>("forge_create_release", { accountId, repo, new: created });

/* ------------------------------------------------------------------ reading */

/** A platform does not tell when something changes: what is older is read again when a screen opens. */
const freshFor = 60_000;

/** Key of data of a platform, shared by the repositories that have the same remote. */
export const placeKey = ({ accountId, repo }: Place, ...name: readonly unknown[]): QueryKey => [
  "forge",
  accountId,
  `${repo.owner}/${repo.name}`,
  ...name,
];

type Options<T> = Pick<UseQueryOptions<T>, "enabled" | "refetchInterval" | "staleTime">;

/** Reads something of a repository. Nothing is asked while no screen shows it. */
export function usePlace<T>(
  place: Place | null,
  name: readonly unknown[],
  read: (place: Place) => Promise<T>,
  { enabled = true, ...options }: Options<T> = {},
): UseQueryResult<T> {
  return useQuery<T>({
    queryKey: place ? placeKey(place, ...name) : ["forge", "none", ...name],
    queryFn: () => read(place as Place),
    enabled: place !== null && enabled,
    staleTime: freshFor,
    ...options,
  });
}

/** A listing read page by page. */
export function usePlacePages<T>(
  place: Place | null,
  name: readonly unknown[],
  read: (place: Place, cursor: string | null) => Promise<Page<T>>,
) {
  return useInfiniteQuery({
    queryKey: place ? placeKey(place, ...name) : ["forge", "none", ...name],
    queryFn: ({ pageParam }) => read(place as Place, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    enabled: place !== null,
    staleTime: freshFor,
  });
}

/** Reads again what is on screen, and later the rest. */
export const refreshPlace = (place: Place, ...name: readonly unknown[]) =>
  queryClient.invalidateQueries({ queryKey: placeKey(place, ...name) });
