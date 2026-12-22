/** Sorting tags, and comparing them with those of a server. Pure, so it can be tested. */
import type { AdvertisedRef } from "@/bindings/AdvertisedRef";
import { tagOid } from "@/ipc/tag";
import type { Tag } from "@/ipc/types";

export type Sort = "date" | "version" | "name";
export type Kind = "lightweight" | "annotated" | "signed";

export const kindOf = ({ annotation }: Tag): Kind =>
  annotation === null ? "lightweight" : annotation.isSigned ? "signed" : "annotated";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** `v1.10.0` after `v1.9.0`, and `v2.0.0-rc.1` before `v2.0.0`. */
export function compareVersions(a: string, b: string): number {
  const split = (name: string) => /^(.*?\d)(?:-(.*))?$/.exec(name) ?? [name, name, undefined];
  const [, coreA = a, preA] = split(a);
  const [, coreB = b, preB] = split(b);
  const byCore = collator.compare(coreA, coreB);
  if (byCore !== 0) return byCore;
  if (preA === undefined || preB === undefined)
    return Number(preB !== undefined) - Number(preA !== undefined);
  return collator.compare(preA, preB);
}

/** Dates and versions start with the latest, names with A. */
export function sortTags(tags: readonly Tag[], sort: Sort): Tag[] {
  return [...tags].sort((a, b) => {
    if (sort === "date") return (b.time ?? 0) - (a.time ?? 0) || compareVersions(b.name, a.name);
    if (sort === "version") return compareVersions(b.name, a.name);
    return collator.compare(a.name, b.name);
  });
}

export function filterTags(tags: readonly Tag[], text: string): Tag[] {
  const words = text.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return tags.filter(({ name, subject }) => {
    const content = `${name} ${subject}`.toLocaleLowerCase();
    return words.every((word) => content.includes(word));
  });
}

export type Presence =
  | { type: "missing" }
  | { type: "same" }
  /** The server has the name, on something else. */
  | { type: "different"; oid: string };

export function presenceOf(tag: Tag, refs: readonly AdvertisedRef[]): Presence {
  const there = refs.find((ref) => ref.name === tag.fullName);
  if (!there) return { type: "missing" };
  return there.oid === tagOid(tag) ? { type: "same" } : { type: "different", oid: there.oid };
}
