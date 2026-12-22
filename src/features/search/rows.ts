import type { RepoPath } from "@/bindings/RepoPath";
import type { SearchLine } from "@/bindings/SearchLine";
import type { SearchResults } from "@/bindings/SearchResults";

export type ResultRow =
  | { type: "file"; key: string; path: RepoPath; matches: number }
  | {
      type: "line";
      key: string;
      path: RepoPath;
      line: SearchLine /** Lines were left out before it. */;
      isAfterGap: boolean;
    };

/** Results as one list: each file, then its lines. */
export function resultRows({ files }: SearchResults, closed: ReadonlySet<RepoPath>): ResultRow[] {
  return files.flatMap((file, index): ResultRow[] => {
    const matches = file.lines.filter((line) => line.column !== null).length;
    const header: ResultRow = { type: "file", key: `${index}`, path: file.path, matches };
    if (closed.has(file.path)) return [header];
    return [
      header,
      ...file.lines.map(
        (line, i): ResultRow => ({
          type: "line",
          key: `${index}:${line.number}`,
          path: file.path,
          line,
          isAfterGap: i > 0 && line.number > (file.lines[i - 1]?.number ?? 0) + 1,
        }),
      ),
    ];
  });
}
