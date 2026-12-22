import i18n from "i18next";
import type { GitErrorPayload } from "./types";

/** The only error type thrown by the IPC layer. */
export class GitError extends Error implements GitErrorPayload {
  override readonly name = "GitError";
  readonly kind: GitErrorPayload["kind"];
  readonly command: string | null;
  readonly exitCode: number | null;
  readonly stderr: string | null;

  constructor(payload: Partial<GitErrorPayload> & { message: string }) {
    super(payload.message);
    this.kind = payload.kind ?? "Unknown";
    this.command = payload.command ?? null;
    this.exitCode = payload.exitCode ?? null;
    this.stderr = payload.stderr ?? null;
  }

  /** The technical text worth showing: what git printed, or the message. */
  get detail(): string {
    return (this.stderr?.trim() || this.message).trim();
  }
}

/** Accepts whatever a failed command throws: a GitError payload, a string, or a JavaScript error. */
export function normalizeError(error: unknown): GitError {
  if (error instanceof GitError) return error;
  if (error instanceof Error) return new GitError({ message: error.message });
  if (typeof error === "string") return new GitError({ message: error });
  if (typeof error === "object" && error !== null) {
    const raw = error as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    const exitCode = raw.exitCode ?? raw.exit_code;
    return new GitError({
      kind: text(raw.kind) ?? "Unknown",
      message: text(raw.message) ?? JSON.stringify(error),
      command: text(raw.command),
      exitCode: typeof exitCode === "number" ? exitCode : null,
      stderr: text(raw.stderr),
    });
  }
  return new GitError({ message: String(error) });
}

/** Plain-language title and help for an error, in the current language. */
export function describeError(error: GitError): { title: string; help: string } {
  const kind = i18n.exists(`errors:${error.kind}.title`) ? error.kind : "Unknown";
  return { title: i18n.t(`errors:${kind}.title`), help: i18n.t(`errors:${kind}.help`) };
}
