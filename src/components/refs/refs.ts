import { useMemo } from "react";
import { useBranches, useTags } from "@/ipc/branch";
import type { Branch, RepoId, Tag } from "@/ipc/types";

export interface PickableRef {
  kind: "local" | "remote" | "tag";
  /** What the user reads and types. The full name when two refs would have the same. */
  name: string;
  fullName: string;
  oid: string;
  /** Seconds since the Unix epoch. */
  time: number | null;
  branch?: Branch;
  tag?: Tag;
}

const noRefs: PickableRef[] = [];

/** Everything that has a name in the repository: local branches, remote ones, tags. */
export function toRefs(branches: readonly Branch[], tags: readonly Tag[]): PickableRef[] {
  const refs = [
    ...branches.map(
      (branch): PickableRef => ({
        kind: branch.remote === null ? "local" : "remote",
        name: branch.name,
        fullName: branch.fullName,
        oid: branch.sha,
        time: branch.tip.time,
        branch,
      }),
    ),
    ...tags.map(
      (tag): PickableRef => ({
        kind: "tag",
        name: tag.name,
        fullName: tag.fullName,
        oid: tag.target,
        time: tag.time,
        tag,
      }),
    ),
  ];
  const seen = new Map<string, number>();
  for (const { name } of refs) seen.set(name, (seen.get(name) ?? 0) + 1);
  return refs.map((ref) => ((seen.get(ref.name) ?? 0) > 1 ? { ...ref, name: ref.fullName } : ref));
}

export function useRefs(repoId: RepoId): PickableRef[] {
  const branches = useBranches(repoId).data;
  const tags = useTags(repoId).data;
  return useMemo(() => (branches ? toRefs(branches, tags ?? []) : noRefs), [branches, tags]);
}

export const findRef = (refs: readonly PickableRef[], text: string): PickableRef | undefined =>
  refs.find((ref) => ref.name === text || ref.fullName === text);

/** What to give the backend: the full name of a ref, which cannot be mistaken, or else what was typed. */
export const toRevision = (refs: readonly PickableRef[], text: string): string =>
  findRef(refs, text.trim())?.fullName ?? text.trim();

/** `refs/heads/main` as people write it: `main`. */
export const shortRef = (name: string) => name.replace(/^refs\/(heads|remotes|tags)\//, "");
