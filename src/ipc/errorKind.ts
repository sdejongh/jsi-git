import type { GitErrorKind } from "@/bindings/GitErrorKind";
import { GitError } from "./errors";

/** Whether an error is of this kind, in the spelling of git-core or in the older one of the interface. */
export function isErrorKind(error: unknown, ...kinds: GitErrorKind[]): boolean {
  if (!(error instanceof GitError)) return false;
  const actual = error.kind.toLowerCase();
  return kinds.some((kind) => kind.toLowerCase() === actual);
}
