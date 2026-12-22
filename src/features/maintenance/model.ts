import type { GcOptions } from "@/bindings/GcOptions";
import type { ObjectCounts } from "@/bindings/ObjectCounts";
import { formatCommand } from "@/components";

/** All that the history takes on the disk, in bytes. */
export const sizeOf = ({ looseSizeKib, packSizeKib, garbageSizeKib }: ObjectCounts) =>
  (looseSizeKib + packSizeKib + garbageSizeKib) * 1024;

export type Tidiness = "tidy" | "soon" | "untidy";

/**
 * Whether a cleanup is worth it. Git itself starts one from 6700 loose objects or 50 packs; well before
 * that, it is not urgent but already faster after.
 */
export function tidinessOf({ loose, packs, garbage }: ObjectCounts): Tidiness {
  if (loose >= 6700 || packs >= 50) return "untidy";
  return loose >= 1000 || packs >= 10 || garbage > 0 ? "soon" : "tidy";
}

/** How old an unused object must be to be deleted for good. */
export const ages = ["3.months.ago", "2.weeks.ago", "now"] as const;
export type Age = (typeof ages)[number];

/** i18n keys cannot have dots. */
export const ageKey = (age: string) => age.replaceAll(".", "_");

/** The command that `maint_gc` runs. */
export const gcCommand = ({ keepReflogs, aggressive, auto, keepLargestPack, prune }: GcOptions): string =>
  formatCommand(
    ...(keepReflogs ? ["-c", "gc.reflogExpire=never", "-c", "gc.reflogExpireUnreachable=never"] : []),
    "gc",
    ...(aggressive ? ["--aggressive"] : []),
    ...(auto ? ["--auto"] : []),
    ...(keepLargestPack ? ["--keep-largest-pack"] : []),
    ...(prune ? [`--prune=${prune}`] : []),
  );
