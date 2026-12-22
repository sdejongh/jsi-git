import type { SearchFile } from "@/bindings/SearchFile";
import type { SearchLine } from "@/bindings/SearchLine";
import type { SearchQuery } from "@/bindings/SearchQuery";
import type { SearchResults } from "@/bindings/SearchResults";
import { logCommand, type MockHandlers, mockError, playProgress } from "@/ipc/mock";
import { fileText, mockFiles } from "@/ipc/mock/files";
import type { RepoId } from "@/ipc/types";

const quoted = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Globs and folders, with `:(exclude)`. */
function matchesPaths(path: string, specs: string[]): boolean {
  const test = (spec: string) => {
    const pattern = quoted(spec.replace(/\/$/, "")).replaceAll("\\*", ".*").replaceAll("\\?", ".");
    return new RegExp(spec.includes("*") ? `${pattern}$` : `^${pattern}(/|$)`).test(path);
  };
  const excluded = specs.filter((spec) => spec.startsWith(":(exclude)")).map((spec) => spec.slice(10));
  const included = specs.filter((spec) => !spec.startsWith(":"));
  return !excluded.some(test) && (included.length === 0 || included.some(test));
}

async function search({ repoId, query, opId }: { repoId: RepoId; query: SearchQuery; opId: string }) {
  await playProgress(opId, repoId, ["Searching"], 300);
  const syntax = query.syntax ?? "fixed";
  let source = syntax === "fixed" ? quoted(query.pattern) : query.pattern;
  if (query.wholeWords) source = `\\b(?:${source})\\b`;
  let regex: RegExp;
  try {
    regex = new RegExp(source, query.ignoreCase ? "i" : "");
  } catch {
    throw mockError("invalidInput", `fatal: -e option, '${query.pattern}': unmatched parenthesis`);
  }
  const scope = query.scope ?? { type: "worktree" };
  const files = mockFiles(repoId, scope.type === "revision" ? scope.revision : "HEAD");
  const limit = query.maxResults ?? 2000;
  const context = query.context ?? 0;
  const results: SearchResults = { files: [], matches: 0, truncated: false };
  for (const [path, file] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const text = file.kind === "submodule" || file.kind === "symlink" ? null : fileText(path, file);
    if (text === null || !matchesPaths(path, query.pathspecs ?? [])) continue;
    const lines = text.replace(/\n$/, "").split("\n");
    const found: SearchResults["files"][number]["lines"] = [];
    let last = -1;
    for (let i = 0; i < lines.length; i++) {
      const match = regex.exec(lines[i] ?? "");
      if (!match) continue;
      if (results.matches >= limit) {
        results.truncated = true;
        break;
      }
      results.matches++;
      for (let at = Math.max(last + 1, i - context); at <= Math.min(lines.length - 1, i + context); at++) {
        const own = regex.exec(lines[at] ?? "");
        const column = own
          ? new TextEncoder().encode((lines[at] ?? "").slice(0, own.index)).length + 1
          : null;
        const line: SearchLine = { number: at + 1, column, text: (lines[at] ?? "").slice(0, 2000) };
        found.push(line);
        last = at;
      }
    }
    if (found.length > 0) results.files.push({ path, lines: found } satisfies SearchFile);
    if (results.truncated) break;
  }
  logCommand(repoId, ["grep", "-n", "-z", "-e", query.pattern], 35);
  return results;
}

export const mockHandlers: MockHandlers = { search_grep: search };
