import i18n from "i18next";
import type { ForgeError } from "@/bindings/forge/ForgeError";
import { type RunOptions, reportError, runOperation } from "@/extensions/actions";
import { openUrl } from "@/ipc/app";
import { type Place, refreshPlace } from "@/ipc/forge";
import type { RepoId } from "@/ipc/types";
import { toast } from "../Toast";

/** Opens a page of a platform in the browser. */
export const browse = (url: string) => openUrl(url).catch((error: unknown) => reportError(error));

interface ForgeOperation<T> extends Pick<RunOptions<T>, "title" | "run" | "success" | "onError" | "refresh"> {
  place: Place & { repoId?: RepoId };
  /** What to read again, by name. Nothing means everything known about the repository. */
  reads?: readonly (readonly unknown[])[];
}

/**
 * Runs what changes something on a platform. There is no Undo: the platform keeps what was sent, and what
 * is serious was confirmed before.
 */
export async function runOnPlatform<T>({ place, reads = [[]], ...options }: ForgeOperation<T>) {
  const result = await runOperation({ repoId: place.repoId ?? null, refresh: [], ...options });
  if (result !== undefined) await Promise.all(reads.map((name) => refreshPlace(place, ...name)));
  return result;
}

/** The main action was done, but not all that goes with it. */
export function reportWarnings(warnings: readonly ForgeError[]): void {
  if (warnings.length === 0) return;
  toast({
    tone: "danger",
    title: i18n.t("forge:warnings"),
    description: warnings.map(({ message }) => message).join("\n"),
    duration: Number.POSITIVE_INFINITY,
  });
}
