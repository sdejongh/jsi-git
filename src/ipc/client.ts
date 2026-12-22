import { invoke, isTauri } from "@tauri-apps/api/core";
import { normalizeError } from "./errors";

export type InvokeArgs = Record<string, unknown>;

type Transport = (command: string, args: InvokeArgs) => Promise<unknown>;

/** True when the page runs in a plain browser or a test, where the mock backend answers. */
export const usesMock = __BROWSER_MOCK__ && !isTauri();

// The constant is repeated at each import: that is what lets the bundler drop the mock from packaged builds.
const transport: Transport =
  __BROWSER_MOCK__ && usesMock
    ? async (command, args) => {
        const { mockInvoke } = await import("./mock");
        return mockInvoke(command, args);
      }
    : invoke;

/**
 * Calls a backend command. Only src/ipc/<domain>.ts files use it; components call those typed wrappers.
 * Always rejects with a GitError.
 */
export async function call<T>(command: string, args: InvokeArgs = {}): Promise<T> {
  try {
    return (await transport(command, args)) as T;
  } catch (error) {
    throw normalizeError(error);
  }
}
