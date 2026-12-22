import type { RefLabel } from "@/bindings/RefLabel";

/** One badge: a ref, or a local branch together with the remote branches of the same name. */
export interface RefGroup {
  key: string;
  name: string;
  kind: RefLabel["kind"];
  isHead: boolean;
  labels: RefLabel[];
  /** Remotes that point here too, such as `origin`. */
  remotes: string[];
}

const rank = { head: 0, localBranch: 1, remoteBranch: 2, tag: 3 };

/** Groups the refs of a commit and puts the most useful first: HEAD, branches, remotes, tags. */
export function groupRefs(labels: readonly RefLabel[]): RefGroup[] {
  const groups: RefGroup[] = [];
  const sorted = [...labels].sort(
    (a, b) => Number(b.isHead) - Number(a.isHead) || rank[a.kind] - rank[b.kind],
  );
  for (const label of sorted) {
    if (label.kind === "remoteBranch") {
      const slash = label.name.indexOf("/");
      const local = groups.find(
        (group) => group.kind === "localBranch" && group.name === label.name.slice(slash + 1),
      );
      if (local) {
        local.labels.push(label);
        local.remotes.push(label.name.slice(0, slash));
        continue;
      }
    }
    groups.push({
      key: label.fullName,
      name: label.name,
      kind: label.kind,
      isHead: label.isHead,
      labels: [label],
      remotes: [],
    });
  }
  return groups;
}

/** How many badges a message column of this width can show next to a readable title. */
export function visibleRefCount(width: number): number {
  return width < 420 ? 1 : width < 640 ? 2 : 3;
}
