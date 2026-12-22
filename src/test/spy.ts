import { onTestFinished, vi } from "vitest";
import { type MockHandler, type MockHandlers, overrideMock } from "@/ipc/mock";

/** Records the calls of a command until the end of the test, and lets the mock answer. */
export function spyOn(handlers: MockHandlers, command: string) {
  const handler = handlers[command];
  if (!handler) throw new Error(`No mock for ${command}`);
  const calls = vi.fn(handler as MockHandler);
  onTestFinished(overrideMock(command, calls));
  return calls;
}
