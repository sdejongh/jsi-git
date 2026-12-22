import { useMemo } from "react";
import type { FileChange } from "@/bindings/FileChange";
import type { FileStatus } from "@/bindings/FileStatus";
import type { IndexFlags } from "@/bindings/IndexFlags";
import { useIgnoredFiles, useIndexFlags } from "@/ipc/file";
import { useChangeDetails, useChangedFiles } from "@/ipc/stage";
import type { RepoId } from "@/ipc/types";
import { type ChangeRow, type Details, toRows } from "./entries";
import { useChangesStore } from "./store";

/** Beyond this, counting the lines of every file would cost more than it tells. */
const MAX_DETAILED = 2000;

const noRows: ChangeRow[] = [];
const byPath = (files: FileChange[] | undefined) => new Map(files?.map((file) => [file.path, file]));

type Sources = [FileStatus[] | undefined, FileStatus[] | undefined, IndexFlags[] | undefined];
/** The list and the detail read the same rows: they are built once for both. */
const built = new Map<RepoId, { sources: Sources; rows: ChangeRow[] }>();

function buildRows(repoId: RepoId, ...sources: Sources): ChangeRow[] {
  const known = built.get(repoId);
  if (known?.sources.every((source, i) => source === sources[i])) return known.rows;
  const [files, ignored, flags] = sources;
  const rows = files ? toRows(ignored ? [...files, ...ignored] : files, flags) : noRows;
  built.set(repoId, { sources, rows });
  return rows;
}

/** Every row of the list, before filtering. */
export function useChangeRows(repoId: RepoId) {
  const query = useChangedFiles(repoId);
  const showIgnored = useChangesStore((state) => state.showIgnored);
  const { data: ignored } = useIgnoredFiles(repoId, showIgnored);
  const { data: flags } = useIndexFlags(repoId);
  const { files } = query;
  const rows = useMemo(
    () => buildRows(repoId, files, showIgnored ? ignored : undefined, flags),
    [repoId, files, ignored, flags, showIgnored],
  );
  /** Without the files that git ignores or was told to leave alone. */
  const count = files?.length ?? 0;
  return { ...query, rows, count };
}

export function useDetails(repoId: RepoId, count: number): Details {
  const enabled = count > 0 && count <= MAX_DETAILED;
  const { data: staged } = useChangeDetails(repoId, "staged", enabled);
  const { data: unstaged } = useChangeDetails(repoId, "unstaged", enabled);
  return useMemo(() => ({ staged: byPath(staged), unstaged: byPath(unstaged) }), [staged, unstaged]);
}
