import type { Blame } from "@/bindings/Blame";
import type { BlameCommit } from "@/bindings/BlameCommit";
import type { BlameHunk } from "@/bindings/BlameHunk";
import type { BlameOptions } from "@/bindings/BlameOptions";
import { logCommand, type MockHandlers, mockError, mockRepo } from "@/ipc/mock";
import { fileText, mockCommit, mockFiles } from "@/ipc/mock/files";
import type { RepoId } from "@/ipc/types";

function blame({ repoId, path, options }: { repoId: RepoId; path: string; options: BlameOptions }): Blame {
  const revision = options.revision ?? "HEAD";
  const file = mockFiles(repoId, options.revision ?? null).get(path);
  const text = file && fileText(path, file);
  if (!file || text === null || text === undefined)
    throw mockError("pathNotFound", `fatal: no such path '${path}'`);
  const { commits, files } = mockRepo(repoId);
  const start = commits.indexOf(mockCommit(repoId, revision));
  const lines = text.replace(/\n$/, "").split("\n");
  const ignored = new Set(options.ignoreRevisions ?? []);
  const isDirty = options.revision === undefined && files.some((entry) => entry.path === path);

  const known = new Map<string, number>();
  const result: Blame = { commits: [], hunks: [] };
  const commitIndex = (oid: string, made: () => BlameCommit) => {
    let index = known.get(oid);
    if (index === undefined) {
      index = result.commits.push(made()) - 1;
      known.set(oid, index);
    }
    return index;
  };
  for (let from = 0, block = 0; from < lines.length; block++) {
    const size = 1 + ((block * 7 + path.length) % 6);
    const chunk = lines.slice(from, from + size);
    const uncommitted = isDirty && block === 1;
    let at = Math.min(commits.length - 1, start + ((block * 13 + path.length) % 29));
    let isIgnored = false;
    while (ignored.has(commits[at]?.oid ?? "") && at < commits.length - 1) {
      at++;
      isIgnored = true;
    }
    const commit = commits[at] as NonNullable<(typeof commits)[number]>;
    const oid = uncommitted ? "0".repeat(40) : commit.oid;
    const parent = uncommitted ? mockCommit(repoId, "HEAD").oid : commit.parents[0];
    const hunk: BlameHunk = {
      commit: commitIndex(oid, () => ({
        oid,
        author: { ...commit.author, utcOffset: 60 },
        committer: { ...commit.committer, utcOffset: 60 },
        subject: uncommitted ? "" : commit.subject,
        isBoundary: !uncommitted && parent === undefined,
        isUncommitted: uncommitted,
      })),
      path,
      // The first block of a file appeared with it: there is nothing before.
      previous: parent && block % 5 !== 0 ? { oid: parent, path } : null,
      lines: chunk.map((line, i) => ({
        number: from + i + 1,
        originalNumber: from + i + 1,
        text: line,
        isIgnored,
        isUnblamable: false,
      })),
    };
    result.hunks.push(hunk);
    from += chunk.length;
  }
  logCommand(repoId, ["blame", "--porcelain", revision, "--", path]);
  return result;
}

export const mockHandlers: MockHandlers = { blame_file: blame };
