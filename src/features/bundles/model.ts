import type { BundleHead } from "@/bindings/BundleHead";
import type { BundleRefspec } from "@/bindings/BundleRefspec";
import type { PickableRef } from "@/components/refs";

/** A ref of a bundle, and what to do with it here. */
export interface Incoming {
  source: string;
  /** What the user reads: "main", or "origin/main". */
  label: string;
  kind: "branch" | "tag";
  oid: string;
  /** The name proposed here. */
  name: string;
  /** This repository has the same ref on the same commit. */
  isHere: boolean;
}

/** Its branches and tags. HEAD only repeats one of them, and other refs are private to tools. */
export function incomingOf(heads: readonly BundleHead[], refs: readonly PickableRef[]): Incoming[] {
  const own = new Map(refs.map((ref) => [ref.fullName, ref]));
  return heads.flatMap(({ oid, name: source }): Incoming[] => {
    const [, group, label = ""] = /^refs\/(heads|remotes|tags)\/(.+)$/s.exec(source) ?? [];
    if (group === undefined || label.endsWith("/HEAD")) return [];
    const kind = group === "tags" ? "tag" : "branch";
    const same = own.get(`refs/${kind === "tag" ? "tags" : "heads"}/${label}`);
    // Never over something else by default.
    const isFree = group !== "remotes" && (same === undefined || same.oid === oid);
    return [
      {
        source,
        label,
        kind,
        oid,
        name: isFree ? label : `bundle/${label}`,
        isHere: group !== "remotes" && same?.oid === oid,
      },
    ];
  });
}

export const refspecOf = ({ source, kind }: Incoming, name: string, force: boolean): BundleRefspec => ({
  source,
  destination: `refs/${kind === "tag" ? "tags" : "heads"}/${name}`,
  force,
});

/** The branch to check out in a clone. Null when the bundle says it itself with HEAD. */
export function branchToCheckOut(heads: readonly BundleHead[]): string | null {
  if (heads.some(({ name }) => name === "HEAD")) return null;
  const branches = heads.flatMap(({ name }) => (name.startsWith("refs/heads/") ? [name.slice(11)] : []));
  return branches.find((name) => name === "main" || name === "master") ?? branches[0] ?? null;
}
