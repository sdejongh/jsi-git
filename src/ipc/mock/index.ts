import type { InvokeArgs } from "../client";
import { handlerNames, type MockHandlers, registerMock, runMock } from "./core";
import { baseHandlers } from "./handlers";

/**
 * A fake backend for the browser and for tests. Features add commands by exporting `mockHandlers` from
 * src/features/<feature>/mock.ts; a feature's handler replaces a provisional one of the same name.
 */
export {
  askMock,
  asOperation,
  changed,
  emitMock,
  logCommand,
  type MockHandler,
  type MockHandlers,
  mockError,
  mockListen,
  overrideMock,
  pause,
  playProgress,
  untilCancelled,
} from "./core";
export { undoEntry } from "./data";
export { configureMock, mockRepo, resetMockState, updateSummary } from "./handlers";

const features = import.meta.glob<MockHandlers>("/src/features/*/mock.ts", { import: "mockHandlers" });

const ready = (async () => {
  registerMock(baseHandlers);
  for (const load of Object.values(features)) registerMock(await load());
})();

export async function mockInvoke(command: string, args: InvokeArgs): Promise<unknown> {
  await ready;
  return runMock(command, args);
}

/** The commands the mock answers. */
export async function mockCommands(): Promise<string[]> {
  await ready;
  return handlerNames();
}
