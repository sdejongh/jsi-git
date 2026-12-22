import { GitError } from "./errors";
import type { ErrorKind } from "./types";

/** Whether an error is of one of these kinds. */
export const isErrorKind = (error: unknown, ...kinds: ErrorKind[]): boolean =>
  error instanceof GitError && kinds.includes(error.kind);
