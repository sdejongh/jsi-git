import type { BackendEvents } from "@/bindings/BackendEvents";
import type { OpStatus } from "@/bindings/OpStatus";
import type { PromptAnswer } from "@/bindings/PromptAnswer";
import type { PromptRequest } from "@/bindings/PromptRequest";
import type { InvokeArgs } from "../client";
import type { AppError, ErrorKind, LoggedCommand, RepoId, Scope } from "../types";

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
const prompts = new Map<string, { request: PromptRequest; reply: (answer: PromptAnswer) => void }>();
let log: LoggedCommand[] = [];
const inTests = import.meta.env.MODE === "test";
let commandCount = 0;
let promptCount = 0;

export function registerMock(added: MockHandlers): void {
  for (const [command, handler] of Object.entries(added)) handlers.set(command, handler);
}

export const handlerNames = () => [...handlers.keys()];

/** For tests: replaces one command. Returns the function that restores it. */
export function overrideMock(command: string, handler: MockHandler): () => void {
  overrides.set(command, handler);
  return () => void overrides.delete(command);
}

export async function runMock(command: string, args: InvokeArgs): Promise<unknown> {
  const handler = overrides.get(command) ?? handlers.get(command);
  if (!handler) {
    throw mockError(
      "unknown",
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

export function mockError(kind: ErrorKind, message: string, stderr = message): AppError {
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

const quote = (arg: string) => (/^[\w./:@=%~^+,-]+$/.test(arg) ? arg : `'${arg}'`);

interface LogOptions {
  durationMs?: number;
  error?: AppError;
  /** Run for the interface itself, such as reading the status: hidden at first. */
  isInternal?: boolean;
}

/** Adds a line to the command log. */
export function logCommand(
  repoId: RepoId | null,
  args: string[],
  { durationMs = 24, error, isInternal = false }: LogOptions = {},
): void {
  const command: LoggedCommand = {
    repoId,
    opId: null,
    isInternal,
    record: {
      id: ++commandCount,
      cwd: "/",
      command: ["git", ...args].map(quote).join(" "),
      mode: isInternal ? "read" : "write",
      startedAt: Date.now() - durationMs,
      result: {
        durationMs,
        exitCode: error ? (error.exitCode ?? 1) : 0,
        cancelled: false,
        stderr: error?.stderr ?? "",
      },
    },
  };
  log = [command, ...log].slice(0, 500);
  emitMock("git:command", command);
}

/** Newest first, like the backend. */
export const mockLog = () => log;
export function clearMockLog(): void {
  log = [];
}

/** Reports the start and the end of an operation, as the backend does for each command that writes. */
export function asOperation(name: string, handler: MockHandler): MockHandler {
  return async (args) => {
    const { opId = `op-${name}`, repoId = null } = args as { opId?: string; repoId?: RepoId | null };
    const startedAt = Date.now();
    const report = (status: OpStatus) => emitMock("op:state", { opId, repoId, name, status, startedAt });
    report("running");
    try {
      const result = await handler(args);
      report("succeeded");
      return result;
    } catch (error) {
      report((error as Partial<AppError>).kind === "cancelled" ? "cancelled" : "failed");
      throw error;
    }
  };
}

/** Asks the user something, as git and ssh do. */
export async function askMock(
  opId: string,
  question: Pick<PromptRequest, "kind" | "message"> & Partial<PromptRequest>,
): Promise<PromptAnswer> {
  const id = `prompt-${++promptCount}`;
  const request: PromptRequest = {
    id,
    repoId: null,
    opId,
    host: null,
    username: null,
    keyPath: null,
    fingerprint: null,
    canRemember: false,
    isRetry: false,
    ...question,
  };
  const answer = await new Promise<PromptAnswer>((reply) => {
    prompts.set(id, { request, reply });
    emitMock("prompt:request", request);
  });
  prompts.delete(id);
  emitMock("prompt:closed", { id, outcome: "answered" });
  if (answer.type === "cancel") throw mockError("cancelled", "The operation was cancelled.");
  return answer;
}

export const openPrompts = () => [...prompts.values()].map(({ request }) => request);
export function answerPrompt(id: string, answer: PromptAnswer): void {
  const prompt = prompts.get(id);
  if (!prompt) throw mockError("promptClosed", "The question is no longer asked.");
  prompt.reply(answer);
}

/** Plays the phases of a long command, with progress events and support for cancelling. */
export async function playProgress(
  opId: string,
  repoId: RepoId | null,
  phases: string[],
  ms = 1600,
): Promise<void> {
  // Each step renders the page, and makes a waiting test search all of it again.
  const steps = inTests ? 2 : 14;
  for (const phase of phases) {
    for (let i = 0; i <= steps; i++) {
      if (cancelled.delete(opId)) throw mockError("cancelled", "The operation was cancelled.");
      const percent = Math.round((i / steps) * 100);
      emitMock("op:progress", {
        opId,
        repoId,
        phase,
        remote: false,
        percent,
        current: percent * 24,
        total: 2400,
        throughput: phase === "Receiving objects" ? `${(percent * 0.13).toFixed(2)} MiB | 4.10 MiB/s` : null,
        done: i === steps,
      });
      await pause(ms / phases.length / steps);
    }
  }
}

/** Runs until the user stops it, like a server. */
export async function untilCancelled(opId: string): Promise<void> {
  while (!cancelled.delete(opId)) await new Promise((resolve) => setTimeout(resolve, 50));
}

export function cancelMock(opId: string): void {
  cancelled.add(opId);
}
