import type { InvokeArgs } from "../client";
import type { BackendEvents } from "../events";
import type { GitErrorPayload, RepoId, Scope } from "../types";

/**
 * Answers one command. `args` is typed loosely because each handler knows its own command.
 * Throw `mockError(...)` to simulate a git failure.
 */
// biome-ignore lint/suspicious/noExplicitAny: the shape depends on the command
export type MockHandler = (args: any) => unknown;
export type MockHandlers = Record<string, MockHandler>;

const handlers = new Map<string, MockHandler>();
const overrides = new Map<string, MockHandler>();
const listeners = new Map<string, Set<(payload: unknown) => void>>();
const cancelled = new Set<string>();
const inTests = import.meta.env.MODE === "test";
let commandCount = 0;

export function registerMock(added: MockHandlers): void {
  for (const [command, handler] of Object.entries(added)) handlers.set(command, handler);
}

/** For tests: replaces one command. Returns the function that restores it. */
export function overrideMock(command: string, handler: MockHandler): () => void {
  overrides.set(command, handler);
  return () => overrides.delete(command);
}

export async function runMock(command: string, args: InvokeArgs): Promise<unknown> {
  const handler = overrides.get(command) ?? handlers.get(command);
  if (!handler) {
    throw mockError(
      "Unknown",
      `No mock for the command "${command}". Add it to src/features/<feature>/mock.ts.`,
    );
  }
  await pause(40);
  // Copies, as serialisation would: the interface must not share objects with the backend.
  return structuredClone(await handler(args));
}

export function mockListen(event: string, handler: (payload: unknown) => void): () => void {
  const set = listeners.get(event) ?? new Set();
  listeners.set(event, set.add(handler));
  return () => set.delete(handler);
}

export function emitMock<E extends keyof BackendEvents>(event: E, payload: BackendEvents[E]): void {
  for (const handler of listeners.get(event) ?? []) handler(payload);
}

export function mockError(kind: GitErrorPayload["kind"], message: string, stderr = message): GitErrorPayload {
  return { kind, message, command: null, exitCode: 1, stderr };
}

/** Waits like a real command; immediate in tests. */
export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, inTests ? 0 : ms));
}

/** Tells the interface that parts of a repository changed, as the file watcher does. */
export function changed(repoId: RepoId, ...scopes: Scope[]): void {
  emitMock("repo:changed", { repoId, scopes });
}

/** Adds a line to the command log. */
export function logCommand(
  repoId: RepoId | null,
  args: string[],
  durationMs = 24,
  error?: GitErrorPayload,
): void {
  emitMock("git:command", {
    id: `cmd-${++commandCount}`,
    repoId,
    args,
    startedAt: new Date(Date.now() - durationMs).toISOString(),
    durationMs,
    exitCode: error ? (error.exitCode ?? 1) : 0,
    stderr: error?.stderr ?? null,
  });
}

/** Plays the phases of a long command, with progress events and support for cancelling. */
export async function playProgress(
  opId: string,
  repoId: RepoId | null,
  phases: string[],
  ms = 1600,
): Promise<void> {
  const steps = 14;
  for (const phase of phases) {
    for (let i = 0; i <= steps; i++) {
      if (cancelled.delete(opId)) throw mockError("Cancelled", "The operation was cancelled.");
      emitMock("op:progress", { opId, repoId, phase, percent: Math.round((i / steps) * 100) });
      await pause(ms / phases.length / steps);
    }
  }
}

export function cancelMock(opId: string): void {
  cancelled.add(opId);
}
