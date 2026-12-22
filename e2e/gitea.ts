import { mkdirSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import type { Desk } from "./app";
import { answerGit, listen } from "./server";

interface Pull {
  number: number;
  title: string;
  body: string;
  source: string;
  target: string;
  head: string;
  base: string;
  state: "open" | "closed";
  merged: boolean;
}
interface Issue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
}
interface Said {
  id: number;
  body: string;
  path?: string;
  position?: number;
  original_position?: number;
}

const user = { id: 1, login: "robin", full_name: "Robin Mercier" };
const now = () => new Date().toISOString();

/** The part of a Gitea server that the application uses, with real repositories. Only this computer reaches it. */
export class FakeGitea {
  readonly token = "t0ken-of-the-test-4f1b";
  url = "";
  close: () => Promise<void> = async () => {};
  readonly root: string;
  readonly pulls: Pull[] = [];
  readonly issues: Issue[] = [];
  /** General comments, by the number of the issue or the pull request. */
  readonly comments = new Map<number, Said[]>();
  /** Reviews of the pull requests, each with its comments on lines. */
  readonly reviews: { id: number; pull: number; state: string; body: string; comments: Said[] }[] = [];
  readonly releases: Record<string, unknown>[] = [];
  /** Every request that came without the right token, or with it at a place it must not be. */
  readonly suspicious: string[] = [];
  private readonly desk: Desk;
  private readonly repositories = new Map<string, { private: boolean; description: string }>();
  private id = 100;
  private number = 0;

  constructor(desk: Desk) {
    this.desk = desk;
    this.root = desk.path("gitea");
    mkdirSync(this.root);
  }

  async start(): Promise<void> {
    const git = answerGit(this.root, { name: user.login, password: this.token }, this.desk.env);
    const server = await listen(async (request, response) => {
      const { pathname, searchParams } = new URL(request.url ?? "/", "http://localhost");
      if (request.url?.includes(this.token)) this.suspicious.push(request.url);
      if (!pathname.startsWith("/api/")) return git(request, response);
      const answer = (status: number, body?: unknown) =>
        response
          .writeHead(status, { "Content-Type": "application/json" })
          .end(body === undefined ? undefined : JSON.stringify(body));
      if (pathname === "/api/v1/version") return answer(200, { version: "1.25.0" });
      if (!pathname.startsWith("/api/v1/")) return answer(404, { message: "Not found" });
      if (request.headers.authorization !== `token ${this.token}`) {
        return answer(401, { message: "invalid username, password or token" });
      }
      try {
        const route = `${request.method} ${decodeURIComponent(pathname.slice("/api/v1".length))}`;
        const [status, body] = this.respond(route, searchParams, await read(request));
        answer(status, body);
      } catch (error) {
        answer(500, { message: String(error) });
      }
    });
    this.url = server.url;
    this.close = server.close;
  }

  folder = (name: string) => join(this.root, `${name}.git`);
  git = (name: string, ...args: string[]) => this.desk.git(this.folder(name), ...args);

  /** A repository that already has commits. */
  host(name: string, from?: string, { isPrivate = true, description = "" } = {}): void {
    const folder = this.folder(name);
    this.repositories.set(name, { private: isPrivate, description });
    this.desk.git(this.root, "init", "--quiet", "--bare", folder);
    if (from) this.desk.git(from, "push", "--quiet", folder, "main");
  }
  isPrivate = (name: string) => this.repositories.get(name)?.private;

  private repository(fullName: string) {
    const [owner, name] = fullName.split("/");
    const known = this.repositories.get(fullName);
    return {
      id: 1,
      name,
      full_name: fullName,
      owner: { ...user, login: owner },
      description: known?.description,
      private: known?.private,
      default_branch: "main",
      html_url: `${this.url}/${fullName}`,
      clone_url: `${this.url}/${fullName}.git`,
      ssh_url: `git@127.0.0.1:${fullName}.git`,
      updated_at: now(),
    };
  }

  private pull(pull: Pull, repo: string) {
    const { number, title, body, state, merged, source, target, head, base } = pull;
    return {
      number,
      title,
      body,
      state,
      merged,
      user,
      head: { ref: source, sha: head, repo: { full_name: repo } },
      base: { ref: target, sha: base, repo: { full_name: repo } },
      merge_base: base,
      mergeable: !merged,
      html_url: `${this.url}/${repo}/pulls/${number}`,
      created_at: now(),
      updated_at: now(),
    };
  }

  private issue(issue: Issue, repo: string) {
    return {
      ...issue,
      user,
      comments: this.comments.get(issue.number)?.length ?? 0,
      html_url: `${this.url}/${repo}/issues/${issue.number}`,
      created_at: now(),
      updated_at: now(),
    };
  }

  private said = (comment: Said) => ({ ...comment, user, created_at: now(), updated_at: now() });

  // biome-ignore lint/suspicious/noExplicitAny: what the application sends
  private respond(route: string, query: URLSearchParams, sent: any): [status: number, body?: unknown] {
    if (route === "GET /user") return [200, user];
    if (route === "GET /user/orgs") return [200, []];
    if (route === "GET /user/repos") {
      return [
        200,
        query.get("page") === "2" ? [] : [...this.repositories.keys()].map((it) => this.repository(it)),
      ];
    }
    if (route === "GET /repos/search") {
      const text = query.get("q") ?? "";
      const found = [...this.repositories.keys()].filter((name) => name.includes(text));
      return [200, { ok: true, data: found.map((name) => this.repository(name)) }];
    }
    if (route === "POST /user/repos") {
      const name = `${user.login}/${sent.name}`;
      if (this.repositories.has(name)) return [409, { message: "The repository already exists." }];
      this.host(name, undefined, { isPrivate: sent.private, description: sent.description ?? "" });
      return [201, this.repository(name)];
    }
    const [, method, repo, rest = ""] = /^(\w+) \/repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(route) ?? [];
    if (!repo || !this.repositories.has(repo)) return [404, { message: "Not found" }];
    const [kind, first, second, third, fourth] = rest.split("/");
    const number = Number(first);
    const to = `${method} ${kind}`;
    if (rest === "") return [200, this.repository(repo)];
    if (kind === "labels") return [200, [{ id: 1, name: "bug", color: "d73a4a" }]];
    if (kind === "assignees") return [200, [user]];

    if (kind === "pulls") {
      if (to === "GET pulls" && !first) {
        const state = query.get("state");
        const shown = this.pulls.filter((it) => state === "all" || it.state === state);
        return [200, shown.map((it) => this.pull(it, repo))];
      }
      if (to === "POST pulls" && !first) return this.propose(repo, sent);
      const pull = this.pulls.find((it) => it.number === number);
      if (!pull) return [404, { message: "Not found" }];
      if (!second && method === "PATCH") pull.state = sent.state;
      if (!second) return [200, this.pull(pull, repo)];
      if (second === "commits") return [200, this.commitsOf(repo, pull)];
      if (second === "merge") return this.merge(repo, pull, sent);
      if (second === "reviews" && fourth === "comments") {
        const review = this.reviews.find((it) => it.id === Number(third));
        return [200, review?.comments.map(this.said) ?? []];
      }
      if (second === "reviews" && method === "GET") {
        const all = this.reviews.filter((it) => it.pull === number);
        return [
          200,
          all.map(({ id, state, body, comments }) => ({
            id,
            user,
            state,
            body,
            submitted_at: now(),
            comments_count: comments.length,
          })),
        ];
      }
      if (second === "reviews") {
        const comments = (sent.comments ?? []).map(
          (it: { body: string; path: string; new_position: number; old_position: number }): Said => ({
            id: ++this.id,
            body: it.body,
            path: it.path,
            position: it.new_position,
            original_position: it.old_position,
          }),
        );
        const { event: state, body = "" } = sent;
        this.reviews.push({ id: ++this.id, pull: number, state, body, comments });
        return [200, {}];
      }
    }
    if (kind === "issues") {
      if (!first && method === "GET") {
        const state = query.get("state");
        const text = query.get("q")?.toLowerCase() ?? "";
        const shown = this.issues.filter(
          (it) => (state === "all" || it.state === state) && it.title.toLowerCase().includes(text),
        );
        return [200, shown.map((it) => this.issue(it, repo))];
      }
      if (!first) {
        const issue: Issue = { number: ++this.number, title: sent.title, body: sent.body, state: "open" };
        this.issues.unshift(issue);
        return [201, this.issue(issue, repo)];
      }
      if (second === "comments" && method === "GET") {
        return [200, (this.comments.get(number) ?? []).map(this.said)];
      }
      if (second === "comments") {
        const comment = { id: ++this.id, body: sent.body };
        this.comments.set(number, [...(this.comments.get(number) ?? []), comment]);
        return [201, this.said(comment)];
      }
      const issue = this.issues.find((it) => it.number === number);
      if (!issue) return [404, { message: "Not found" }];
      if (method === "PATCH" && sent.state) issue.state = sent.state;
      return [200, this.issue(issue, repo)];
    }
    if (kind === "commits") {
      const check = {
        status: "success",
        context: "tests",
        description: "2 min",
        target_url: `${this.url}/log`,
      };
      return [200, { state: "success", statuses: [check] }];
    }
    if (rest === "actions/runs") {
      const sha = this.git(repo, "rev-parse", "main");
      const run = {
        id: 7,
        display_title: "docs: describe the project",
        status: "completed",
        conclusion: "failure",
      };
      const more = { head_branch: "main", head_sha: sha, event: "push", created_at: now() };
      return [200, { total_count: 1, workflow_runs: [{ ...run, ...more }] }];
    }
    if (rest === "actions/runs/7/jobs") {
      const job = { id: 1, run_id: 7, status: "completed", html_url: `${this.url}/log` };
      const jobs = [
        { ...job, name: "linux", conclusion: "success" },
        { ...job, id: 2, name: "windows", conclusion: "failure" },
      ];
      return [200, query.get("page") === "2" ? { jobs: [] } : { jobs }];
    }
    if (rest === "releases" && method === "GET") return [200, this.releases];
    if (rest === "releases") {
      // Without the tag, a server makes one from the last commit: the application must have pushed it.
      this.git(repo, "rev-parse", "--verify", `refs/tags/${sent.tag_name}`);
      const release = { ...sent, id: ++this.id, author: user, created_at: now(), published_at: now() };
      this.releases.unshift(release);
      return [201, release];
    }
    return [404, { message: `Not found: ${route}` }];
  }

  private propose(repo: string, sent: { title: string; body: string; head: string; base: string }) {
    const head = this.git(repo, "rev-parse", "--verify", `refs/heads/${sent.head}`);
    const base = this.git(repo, "merge-base", sent.base, head);
    const number = ++this.number;
    this.git(repo, "update-ref", `refs/pull/${number}/head`, head);
    const { title, body, head: source, base: target } = sent;
    const pull: Pull = { number, title, body, source, target, head, base, state: "open", merged: false };
    this.pulls.unshift(pull);
    return [201, this.pull(pull, repo)] as [number, unknown];
  }

  private commitsOf(repo: string, { base, head }: Pull) {
    const lines = this.git(repo, "log", "--format=%H%x09%an%x09%aI%x09%s", `${base}..${head}`).split("\n");
    return lines.map((line) => {
      const [sha, name, date, message] = line.split("\t");
      return { sha, commit: { message, author: { name, email: "robin@example.org", date } } };
    });
  }

  private merge(
    repo: string,
    pull: Pull,
    sent: { do: string; head_commit_id?: string; delete_branch_after_merge?: boolean },
  ): [number, unknown?] {
    if (sent.head_commit_id !== pull.head) return [409, { message: "The head of the branch moved." }];
    const { target, head, number, source } = pull;
    const tree = this.git(repo, "merge-tree", "--write-tree", target, head);
    const title = `Merge pull request #${number}`;
    const merged = this.git(repo, "commit-tree", tree, "-p", target, "-p", head, "-m", title);
    this.git(repo, "update-ref", `refs/heads/${target}`, merged);
    if (sent.delete_branch_after_merge) this.git(repo, "update-ref", "-d", `refs/heads/${source}`);
    Object.assign(pull, { merged: true, state: "closed" });
    return [200];
  }
}

async function read(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString();
  return text === "" ? {} : JSON.parse(text);
}
