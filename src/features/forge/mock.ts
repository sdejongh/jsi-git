import type { CheckedForgeAccount } from "@/bindings/CheckedForgeAccount";
import type { ForgeAccount } from "@/bindings/ForgeAccount";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import type { ActionOutcome } from "@/bindings/forge/ActionOutcome";
import type { Capabilities } from "@/bindings/forge/Capabilities";
import type { CiJob } from "@/bindings/forge/CiJob";
import type { CiRun } from "@/bindings/forge/CiRun";
import type { CiState } from "@/bindings/forge/CiState";
import type { Comment } from "@/bindings/forge/Comment";
import type { CommitStatus } from "@/bindings/forge/CommitStatus";
import type { DiffComment } from "@/bindings/forge/DiffComment";
import type { Issue } from "@/bindings/forge/Issue";
import type { IssueFilter } from "@/bindings/forge/IssueFilter";
import type { Label } from "@/bindings/forge/Label";
import type { NewIssue } from "@/bindings/forge/NewIssue";
import type { NewPullRequest } from "@/bindings/forge/NewPullRequest";
import type { NewRelease } from "@/bindings/forge/NewRelease";
import type { NewRepository } from "@/bindings/forge/NewRepository";
import type { NewReview } from "@/bindings/forge/NewReview";
import type { PlatformKind } from "@/bindings/forge/PlatformKind";
import type { PullRequest } from "@/bindings/forge/PullRequest";
import type { PullRequestFilter } from "@/bindings/forge/PullRequestFilter";
import type { Release } from "@/bindings/forge/Release";
import type { RepoQuery } from "@/bindings/forge/RepoQuery";
import type { RepoRef } from "@/bindings/forge/RepoRef";
import type { Repository } from "@/bindings/forge/Repository";
import type { Review } from "@/bindings/forge/Review";
import type { ReviewThread } from "@/bindings/forge/ReviewThread";
import type { RunFilter } from "@/bindings/forge/RunFilter";
import type { User } from "@/bindings/forge/User";
import type { HostedRemote } from "@/bindings/HostedRemote";
import type { PullRequestRange } from "@/bindings/PullRequestRange";
import type { PullRequestSource } from "@/bindings/PullRequestSource";
import type { Settings } from "@/bindings/Settings";
import { asOperation, logCommand, type MockHandlers, mockError, mockRepo, pause } from "@/ipc/mock";
import { emitMock } from "@/ipc/mock/core";
import { baseHandlers } from "@/ipc/mock/handlers";
import type { ErrorKind, RepoId } from "@/ipc/types";

/**
 * A platform in memory. Any token opens an account, except "expired", which is refused, and "limited",
 * which lacks a permission.
 */

type At = { accountId: string; repo: RepoRef };
type Numbered = At & { number: number };

const settings = () => baseHandlers.settings_get?.({}) as Settings;

function fail(kind: ErrorKind, message: string): never {
  throw mockError(kind, message, "");
}

const capabilities: Record<PlatformKind, Capabilities> = (() => {
  const base: Capabilities = {
    draftPullRequests: true,
    reviewers: true,
    requestChanges: true,
    resolveThreads: true,
    mergeMethods: ["merge", "squash", "rebase"],
    deleteBranchOnMerge: true,
    internalVisibility: true,
    forkWithName: true,
    rerunRun: true,
    rerunFailedJobs: true,
    rerunJob: true,
    draftReleases: true,
    prereleases: true,
    scopeDetection: true,
  };
  const gitea: Capabilities = {
    ...base,
    mergeMethods: ["merge", "squash", "rebase", "rebaseMerge", "fastForward"],
    internalVisibility: false,
    scopeDetection: false,
  };
  return {
    github: base,
    gitlab: { ...base, mergeMethods: ["merge", "squash"], draftReleases: false, prereleases: false },
    gitea,
    forgejo: { ...gitea, resolveThreads: false, rerunFailedJobs: false },
  };
})();

/* --------------------------------------------------------------------- data */

const user = (id: number, login: string, name: string): User => ({
  id,
  login,
  name,
  avatarUrl: null,
  webUrl: null,
});
const people = [
  user(1, "robin", "Robin Mercier"),
  user(2, "amina", "Amina Diallo"),
  user(3, "tomasz", "Tomasz Nowak"),
  user(4, "renovate", "Renovate"),
];
const [robin, amina, tomasz, renovate] = people as [User, User, User, User];
const labels: Label[] = [
  { name: "bug", color: "#d73a4a", description: "Something does not work" },
  { name: "enhancement", color: "#a2eeef", description: "New feature or request" },
  { name: "documentation", color: "#0075ca", description: null },
  { name: "good first issue", color: "#7057ff", description: "Good for newcomers" },
];
const [bug, enhancement, documentation] = labels as [Label, Label, Label];

const hour = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * hour).toISOString();

interface Hosted {
  pulls: PullRequest[];
  issues: Issue[];
  threads: Map<number, ReviewThread[]>;
  reviews: Map<number, Review[]>;
  comments: Map<number, Comment[]>;
  runs: CiRun[];
  releases: Release[];
  next: number;
}

interface Platform {
  repositories: Map<string, Repository>;
  hosted: Map<string, Hosted>;
}

/** One for each start of the mock. */
const platforms = new WeakMap<Settings, Platform>();
function platform(): Platform {
  const key = settings();
  const known = platforms.get(key);
  if (known) return known;
  const made: Platform = { repositories: new Map(), hosted: new Map() };
  platforms.set(key, made);
  return made;
}

function accountOf(id: string): ForgeAccount {
  return (
    settings().forge.accounts.find((account) => account.id === id) ??
    fail("unknown", `There is no account "${id}".`)
  );
}

const nameOf = ({ owner, name }: RepoRef) => `${owner}/${name}`;
const hostOf = (address: string) => new URL(address).host;

function repository({ accountId, repo }: At, more: Partial<Repository> = {}): Repository {
  const { webUrl } = accountOf(accountId);
  const fullName = nameOf(repo);
  return {
    id: 1,
    repo,
    fullName,
    description: null,
    visibility: "private",
    fork: false,
    parent: null,
    archived: false,
    defaultBranch: "main",
    webUrl: `${webUrl}/${fullName}`,
    cloneUrlHttps: `${webUrl}/${fullName}.git`,
    cloneUrlSsh: `git@${hostOf(webUrl)}:${fullName}.git`,
    stars: 0,
    updatedAt: ago(5),
    mergeMethods: [],
    ...more,
  };
}

let ids = 1000;
const comment = (author: User | null, body: string, hours: number): Comment => ({
  id: ++ids,
  author,
  body,
  createdAt: ago(hours),
  updatedAt: ago(hours),
  webUrl: null,
});

const description = `The invoices of the last month could not be exported, because the date was read in the time zone of the server.

- [x] Read the dates in the time zone of the account
- [ ] Say so in the [documentation](docs/export.md)

\`\`\`ts
const day = startOfDay(date, account.zone);
\`\`\`

![Export screen](https://images.example.org/export.png)`;

/** Commits of the repository that has this remote, so that the marks fall on rows of its history. */
function tipsOf(repo: RepoRef): { main: string; recent: string[]; branch: string } {
  const { registry } = { registry: baseHandlers.repo_list?.({}) as { repositories: { id: RepoId }[] } };
  for (const { id } of registry.repositories) {
    const mock = mockRepo(id);
    if (!mock.remotes.some(({ urls }) => urls.some((url) => url.includes(nameOf(repo))))) continue;
    const recent = mock.commits.slice(0, 12).map((commit) => commit.oid);
    const branch = mock.branches.remote.find((item) => item.name !== "main");
    const main = mock.branches.remote.find((item) => item.name === "main");
    return {
      recent,
      main: main?.tip.oid ?? (recent[0] as string),
      branch: branch?.tip.oid ?? (recent[0] as string),
    };
  }
  return { main: "0".repeat(40), recent: [], branch: "0".repeat(40) };
}

function hosted(at: At): Hosted {
  const { hosted: all } = platform();
  const account = accountOf(at.accountId);
  const key = `${account.webUrl}/${nameOf(at.repo)}`;
  const known = all.get(key);
  if (known) return known;
  const { main, branch, recent } = tipsOf(at.repo);
  const path =
    account.platform === "gitlab" ? "-/merge_requests" : account.platform === "github" ? "pull" : "pulls";
  const pull = (number: number, more: Partial<PullRequest>): PullRequest => ({
    number,
    title: "",
    body: "",
    state: "open",
    draft: false,
    author: amina,
    sourceBranch: `fix/${number}`,
    targetBranch: "main",
    headSha: branch,
    baseSha: main,
    fromFork: false,
    sourceRepo: at.repo,
    labels: [],
    assignees: [],
    reviewers: [],
    mergeable: true,
    webUrl: `${key}/${path}/${number}`,
    headRef: `refs/pull/${number}/head`,
    createdAt: ago(30),
    updatedAt: ago(3),
    ...more,
  });
  const issue = (number: number, more: Partial<Issue>): Issue => ({
    number,
    title: "",
    body: "",
    state: "open",
    author: tomasz,
    labels: [],
    assignees: [],
    commentCount: 0,
    webUrl: `${key}/issues/${number}`,
    createdAt: ago(80),
    updatedAt: ago(20),
    ...more,
  });
  const run = (id: number, sha: string, state: CiState, more: Partial<CiRun> = {}): CiRun => ({
    id,
    name: "Tests",
    state,
    branch: "main",
    sha,
    event: "push",
    webUrl: `${key}/actions/runs/${id}`,
    createdAt: ago(id === 90 ? 1 : 100 - id),
    updatedAt: ago(1),
    ...more,
  });
  const made: Hosted = {
    next: 43,
    pulls: [
      pull(42, {
        title: "Export the invoices in the time zone of the account",
        body: description,
        labels: [bug],
        reviewers: [robin],
        sourceBranch: "fix/export-time-zone",
      }),
      pull(40, {
        title: "Rate limits by API key",
        draft: true,
        author: tomasz,
        labels: [enhancement],
        sourceBranch: "feature/rate-limits",
        updatedAt: ago(26),
      }),
      pull(37, {
        title: "Update dependency vite to v7",
        author: renovate,
        mergeable: false,
        fromFork: true,
        sourceRepo: { owner: "renovate", name: at.repo.name },
        updatedAt: ago(90),
      }),
      pull(35, { title: "Sessions no longer expire early", state: "merged", updatedAt: ago(200) }),
      pull(31, { title: "Try another router", state: "closed", author: robin, updatedAt: ago(400) }),
    ],
    issues: [
      issue(41, {
        title: "The export fails when the account is in Tokyo",
        body: "1. Choose Tokyo in the settings\n2. Export the invoices of the last month\n\nThe **last day** is missing.",
        labels: [bug],
        assignees: [amina],
        commentCount: 2,
      }),
      issue(38, { title: "Explain the keyboard shortcuts", labels: [documentation], author: robin }),
      issue(29, { title: "Dark theme for the invoices", state: "closed", labels: [enhancement] }),
    ],
    threads: new Map([
      [
        42,
        [
          {
            id: "t1",
            resolved: null,
            path: null,
            oldLine: null,
            newLine: null,
            comments: [comment(tomasz, "Works here with an account in **Tokyo**.", 20)],
          },
          {
            id: "t2",
            resolved: false,
            path: "src/app.ts",
            oldLine: null,
            newLine: 2,
            comments: [
              comment(robin, "Could this name say what it holds?", 12),
              comment(amina, "Yes, I will rename it.", 10),
            ],
          },
          {
            id: "t3",
            resolved: true,
            path: "README.md",
            oldLine: null,
            newLine: 1,
            comments: [comment(robin, "There is a word missing here.", 15)],
          },
        ],
      ],
    ]),
    reviews: new Map([
      [42, [{ id: "r1", author: tomasz, state: "approved", body: "Thank you!", submittedAt: ago(8) }]],
    ]),
    comments: new Map([[41, [comment(robin, "I can see it too.", 60), comment(amina, "Fixed by #42.", 28)]]]),
    runs: recent.map((sha, i) =>
      run(90 - i, sha, (["running", "success", "failure", "success"] as const)[i % 4] ?? "success"),
    ),
    releases: [
      {
        tagName: "v4.1.0",
        name: "4.1: faster exports",
        body: "## What changed\n\n- Rate limits by API key\n- Invoices can be exported as CSV",
        draft: false,
        prerelease: false,
        author: robin,
        webUrl: `${key}/releases/tag/v4.1.0`,
        createdAt: ago(700),
        publishedAt: ago(700),
      },
    ],
  };
  all.set(key, made);
  return made;
}

const pullOf = (at: Numbered): PullRequest =>
  hosted(at).pulls.find(({ number }) => number === at.number) ??
  fail("forgeNotFound", "The target couldn't be found.");
const issueOf = (at: Numbered): Issue =>
  hosted(at).issues.find(({ number }) => number === at.number) ??
  fail("forgeNotFound", "The target couldn't be found.");
const me = ({ accountId }: { accountId: string }): User => {
  const { login, name } = accountOf(accountId);
  return people.find((item) => item.login === login) ?? user(9, login, name ?? login);
};
function addTo<T>(map: Map<number, T[]>, number: number, item: T): void {
  map.set(number, [...(map.get(number) ?? []), item]);
}
const all = <T>(items: T[]) => ({ items, truncated: false });
const page = <T>(items: T[]) => ({ items, next: null });
const done: ActionOutcome = { warnings: [] };

function matches(
  item: PullRequest | Issue,
  { search, labels: wanted, author }: Pick<IssueFilter, "search" | "labels" | "author">,
): boolean {
  return (
    (!search || item.title.toLowerCase().includes(search.toLowerCase())) &&
    wanted.every((name) => item.labels.some((label) => label.name === name)) &&
    (author === null || item.author?.login === author)
  );
}

/* ----------------------------------------------------------------- accounts */

function check(token: string): string[] {
  if (token === "expired") fail("forgeUnauthorized", "401 Unauthorized: bad credentials");
  return token === "limited" ? ["workflow"] : [];
}

function saved(): void {
  emitMock("settings:changed", structuredClone(settings()));
}

const hosts = /^(?:[a-z+]+:\/\/(?:[^@/]*@)?([^/]+)\/|(?:[^@/]+@)?([^:/]{2,}):(?!\/))(.+?)(?:\.git)?\/?$/;

function remotes({ repoId }: { repoId: RepoId }): HostedRemote[] {
  const { accounts, hosts: linked } = settings().forge;
  return mockRepo(repoId).remotes.map(({ name, urls: [url = ""] }) => {
    const [, web, ssh, path = ""] = hosts.exec(url) ?? [];
    const host = web ?? ssh ?? null;
    const serving = accounts.filter(({ id, webUrl }) => hostOf(webUrl) === host || linked[host ?? ""] === id);
    const at = path.lastIndexOf("/");
    return {
      remote: name,
      host,
      repo: serving.length > 0 && at > 0 ? { owner: path.slice(0, at), name: path.slice(at + 1) } : null,
      accounts: serving.map(({ id }) => id),
      platform: (["github", "gitlab"] as const).find((kind) => host === `${kind}.com`) ?? null,
      webUrl: host && `https://${host}`,
    };
  });
}

interface Added {
  platform: PlatformKind;
  webUrl: string;
  allowInsecureHttp: boolean;
  token: string;
  useForGit: boolean;
}

export const mockHandlers: MockHandlers = {
  forge_accounts: () =>
    settings().forge.accounts.map(
      (account): ForgeAccountInfo => ({
        ...account,
        hasToken: true,
        capabilities: capabilities[account.platform],
      }),
    ),
  forge_detect: ({ webUrl }: { webUrl: string }): PlatformKind | null => {
    if (webUrl.includes("nowhere")) fail("forgeNetwork", "dns error: failed to lookup address");
    return /gitlab/.test(webUrl) ? "gitlab" : /^https:\/\/git\./.test(webUrl) ? "gitea" : null;
  },
  forge_add_account: async (added: Added): Promise<CheckedForgeAccount> => {
    await pause(500);
    const missingScopes = check(added.token);
    const { token: _, ...account } = added;
    const id = `account-${++ids}`;
    settings().forge.accounts.push({ id, login: "robin", name: "Robin Mercier", ...account });
    saved();
    return { id, login: "robin", missingScopes };
  },
  forge_replace_token: ({ accountId, token }: { accountId: string; token: string }): CheckedForgeAccount => ({
    id: accountId,
    login: accountOf(accountId).login,
    missingScopes: check(token),
  }),
  forge_check_account: async ({ accountId }: { accountId: string }): Promise<CheckedForgeAccount> => {
    await pause(400);
    return { id: accountId, login: accountOf(accountId).login, missingScopes: [] };
  },
  forge_remove_account: ({ accountId }: { accountId: string }) => {
    const { forge } = settings();
    forge.accounts = forge.accounts.filter(({ id }) => id !== accountId);
    for (const [host, id] of Object.entries(forge.hosts)) if (id === accountId) delete forge.hosts[host];
    saved();
  },
  forge_use_for_git: ({ accountId, allowed }: { accountId: string; allowed: boolean }) => {
    accountOf(accountId).useForGit = allowed;
    saved();
  },
  forge_link_host: ({ host, accountId }: { host: string; accountId: string | null }) => {
    const { forge } = settings();
    if (accountId) forge.hosts[host] = accountId;
    else delete forge.hosts[host];
    saved();
  },
  forge_remotes: remotes,

  /* ------------------------------------------------------------ repositories */

  forge_repositories: async ({ accountId, query }: { accountId: string; query: RepoQuery }) => {
    await pause(300);
    const { login } = accountOf(accountId);
    const listed = [
      ...platform().repositories.values(),
      repository(
        { accountId, repo: { owner: login, name: "field-notes" } },
        { description: "Notes taken outside, with their place" },
      ),
      repository(
        { accountId, repo: { owner: "northwind", name: "storefront" } },
        { description: "The shop", visibility: "public" },
      ),
      repository(
        { accountId, repo: { owner: login, name: "compass" } },
        { fork: true, parent: "orienteer/compass", visibility: "public" },
      ),
    ];
    const text = query.search?.toLowerCase() ?? "";
    return page(listed.filter(({ fullName }) => fullName.toLowerCase().includes(text)));
  },
  forge_owners: () => all([{ login: "northwind", name: "Northwind" }]),
  forge_repository: (at: At) => platform().repositories.get(nameOf(at.repo)) ?? repository(at),
  forge_create_repository: async (args: { accountId: string; new: NewRepository; confirmed: boolean }) => {
    const { accountId, new: created, confirmed } = args;
    await pause(500);
    if (created.visibility === "public" && !confirmed) fail("confirmationRequired", "A public repository.");
    const repo = { owner: created.owner ?? accountOf(accountId).login, name: created.name };
    const { repositories } = platform();
    if (repositories.has(nameOf(repo)))
      fail("forgeConflict", "The repository with the same name already exists.");
    const made = repository(
      { accountId, repo },
      { visibility: created.visibility, description: created.description },
    );
    repositories.set(made.fullName, made);
    return made;
  },
  forge_fork: async (args: At & { options: { owner: string | null; name: string | null } }) => {
    await pause(600);
    const { accountId, repo, options } = args;
    const copy = { owner: options.owner ?? accountOf(accountId).login, name: options.name ?? repo.name };
    const made = repository({ accountId, repo: copy }, { fork: true, parent: nameOf(repo) });
    platform().repositories.set(made.fullName, made);
    return made;
  },

  /* ----------------------------------------------------------- pull requests */

  forge_pulls: async ({ filter, ...at }: At & { filter: PullRequestFilter }) => {
    await pause(250);
    const { state } = filter;
    return page(
      hosted(at).pulls.filter((it) => (state === "all" || it.state === state) && matches(it, filter)),
    );
  },
  forge_pull: (at: Numbered) => pullOf(at),
  forge_pull_commits: (at: Numbered) =>
    all([
      {
        sha: pullOf(at).headSha as string,
        message: "fix: read the dates in the time zone of the account\n\nThe server may be anywhere.",
        authorName: "Amina Diallo",
        authorEmail: null,
        date: ago(29),
      },
    ]),
  forge_pull_threads: (at: Numbered) => all(hosted(at).threads.get(at.number) ?? []),
  forge_pull_reviews: (at: Numbered) => all(hosted(at).reviews.get(at.number) ?? []),
  forge_fetch_pull: asOperation(
    "forge_fetch_pull",
    async (args: {
      repoId: RepoId;
      remote: string;
      source: PullRequestSource;
    }): Promise<PullRequestRange> => {
      const { repoId, remote, source } = args;
      await pause(600);
      logCommand(repoId, ["fetch", "--no-tags", "--no-write-fetch-head", remote, source.headRef]);
      return { base: source.base, head: source.head };
    },
  ),
  forge_create_pull: async ({ new: created, ...at }: At & { new: NewPullRequest }) => {
    await pause(400);
    const place = hosted(at);
    const [model] = place.pulls;
    const number = place.next++;
    const pullRequest: PullRequest = {
      ...(model as PullRequest),
      number,
      title: created.title,
      body: created.body,
      state: "open",
      draft: created.draft,
      author: me(at),
      sourceBranch: created.sourceBranch,
      targetBranch: created.targetBranch,
      labels: labels.filter(({ name }) => created.labels.includes(name)),
      reviewers: people.filter(({ login }) => created.reviewers.includes(login)),
      assignees: [],
      webUrl: (model as PullRequest).webUrl.replace(/\d+$/, String(number)),
      headRef: `refs/pull/${number}/head`,
      createdAt: ago(0),
      updatedAt: ago(0),
    };
    place.pulls.unshift(pullRequest);
    return { pullRequest, warnings: [] };
  },
  forge_comment_pull: ({ body, ...at }: Numbered & { body: string }) => {
    addTo(hosted(at).threads, at.number, {
      id: `t${++ids}`,
      resolved: null,
      path: null,
      oldLine: null,
      newLine: null,
      comments: [comment(me(at), body, 0)],
    });
  },
  forge_comment_diff: ({ comment: sent, ...at }: Numbered & { comment: DiffComment }) => {
    const { path, oldLine, newLine, body } = sent;
    const comments = [comment(me(at), body, 0)];
    addTo(hosted(at).threads, at.number, {
      id: `t${++ids}`,
      resolved: false,
      path,
      oldLine,
      newLine,
      comments,
    });
  },
  forge_reply: ({ threadId, body, ...at }: Numbered & { threadId: string; body: string }) => {
    const thread = hosted(at)
      .threads.get(at.number)
      ?.find(({ id }) => id === threadId);
    thread?.comments.push(comment(me(at), body, 0));
  },
  forge_resolve: ({ threadId, resolved, ...at }: Numbered & { threadId: string; resolved: boolean }) => {
    const thread = hosted(at)
      .threads.get(at.number)
      ?.find(({ id }) => id === threadId);
    if (thread) thread.resolved = resolved;
  },
  forge_review: ({ review, ...at }: Numbered & { review: NewReview }) => {
    const { verdict, body } = review;
    const state = (
      { approve: "approved", requestChanges: "changesRequested", comment: "commented" } as const
    )[verdict];
    addTo(hosted(at).reviews, at.number, {
      id: `r${++ids}`,
      author: me(at),
      state,
      body,
      submittedAt: ago(0),
    });
    return done;
  },
  forge_merge_pull: async ({ confirmed, ...at }: Numbered & { confirmed: boolean }) => {
    await pause(500);
    if (!confirmed) fail("confirmationRequired", "Merging cannot be undone.");
    const pull = pullOf(at);
    if (pull.mergeable === false) fail("forgeConflict", "The pull request has conflicts.");
    pull.state = "merged";
    return done;
  },
  forge_set_pull_state: ({ open, ...at }: Numbered & { open: boolean }) => {
    pullOf(at).state = open ? "open" : "closed";
  },

  /* ------------------------------------------------------------------ issues */

  forge_issues: async ({ filter, ...at }: At & { filter: IssueFilter }) => {
    await pause(250);
    const { state, assignee } = filter;
    return page(
      hosted(at).issues.filter(
        (it) =>
          (state === "all" || it.state === state) &&
          matches(it, filter) &&
          (assignee === null || it.assignees.some(({ login }) => login === assignee)),
      ),
    );
  },
  forge_issue: (at: Numbered) => issueOf(at),
  forge_issue_comments: (at: Numbered) => all(hosted(at).comments.get(at.number) ?? []),
  forge_create_issue: ({ new: created, ...at }: At & { new: NewIssue }) => {
    const place = hosted(at);
    const number = place.next++;
    const issue: Issue = {
      number,
      title: created.title,
      body: created.body,
      state: "open",
      author: me(at),
      labels: labels.filter(({ name }) => created.labels.includes(name)),
      assignees: people.filter(({ login }) => created.assignees.includes(login)),
      commentCount: 0,
      webUrl: `${accountOf(at.accountId).webUrl}/${nameOf(at.repo)}/issues/${number}`,
      createdAt: ago(0),
      updatedAt: ago(0),
    };
    place.issues.unshift(issue);
    return issue;
  },
  forge_comment_issue: ({ body, ...at }: Numbered & { body: string }) => {
    issueOf(at).commentCount++;
    addTo(hosted(at).comments, at.number, comment(me(at), body, 0));
  },
  forge_set_issue_state: ({ open, ...at }: Numbered & { open: boolean }) => {
    issueOf(at).state = open ? "open" : "closed";
  },
  forge_labels: () => all(labels),
  forge_set_labels: (args: Numbered & { subject: string; labels: string[] }) => {
    const subject = args.subject === "issue" ? issueOf(args) : pullOf(args);
    subject.labels = labels.filter(({ name }) => args.labels.includes(name));
  },
  forge_assignable_users: () => all(people),
  forge_set_assignees: (args: Numbered & { subject: string; logins: string[] }) => {
    const subject = args.subject === "issue" ? issueOf(args) : pullOf(args);
    subject.assignees = people.filter(({ login }) => args.logins.includes(login));
  },

  /* ---------------------------------------------- continuous integration, releases */

  forge_commit_status: ({ sha, ...at }: At & { sha: string }): CommitStatus => {
    const run = hosted(at).runs.find((item) => item.sha === sha);
    if (!run) return { state: null, checks: [] };
    const { state, webUrl: url } = run;
    return {
      state,
      checks: [
        { name: "Tests / linux", state: "success", description: "Successful in 2 min", url },
        { name: "Tests / windows", state, description: null, url },
      ],
    };
  },
  forge_ci_runs: async ({ filter, ...at }: At & { filter: RunFilter }) => {
    await pause(250);
    return page(
      hosted(at).runs.filter(
        ({ branch, sha }) =>
          (!filter.branch || branch === filter.branch) && (!filter.sha || sha === filter.sha),
      ),
    );
  },
  forge_ci_jobs: ({ runId, ...at }: At & { runId: number }) => {
    const run = hosted(at).runs.find(({ id }) => id === runId) ?? fail("forgeNotFound", "Not found.");
    const job = (id: number, name: string, state: CiState): CiJob => ({
      id,
      runId,
      name,
      stage: null,
      state,
      logUrl: `${run.webUrl}/jobs/${id}`,
      startedAt: ago(1),
      finishedAt: state === "running" ? null : new Date(Date.now() - hour + 125_000).toISOString(),
    });
    return all([job(1, "linux", "success"), job(2, "windows", run.state)]);
  },
  forge_rerun: ({ target, ...at }: At & { target: { runId: number } }) => {
    const run = hosted(at).runs.find(({ id }) => id === target.runId);
    if (run) run.state = "running";
  },
  forge_releases: (at: At) => page(hosted(at).releases),
  forge_create_release: ({ new: created, ...at }: At & { new: NewRelease }): Release => {
    const { tagName, name, body, draft, prerelease } = created;
    const release: Release = {
      tagName,
      name,
      body,
      draft,
      prerelease,
      author: me(at),
      webUrl: `${accountOf(at.accountId).webUrl}/${nameOf(at.repo)}/releases/tag/${tagName}`,
      createdAt: ago(0),
      publishedAt: draft ? null : ago(0),
    };
    hosted(at).releases.unshift(release);
    return release;
  },
};
