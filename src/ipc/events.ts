import { listen } from "@tauri-apps/api/event";
import type { BackendEvents } from "@/bindings/BackendEvents";
import { usesMock } from "./client";

/** Listens to a backend event. Returns the function that stops listening. */
export function subscribe<E extends keyof BackendEvents>(
  event: E,
  handler: (payload: BackendEvents[E]) => void,
): () => void {
  let stopped = false;
  let stop: (() => void) | undefined;
  const start =
    __BROWSER_MOCK__ && usesMock
      ? import("./mock").then(({ mockListen }) => mockListen(event, handler as (payload: unknown) => void))
      : listen<BackendEvents[E]>(event, ({ payload }) => handler(payload));
  void start.then((unlisten) => {
    if (stopped) unlisten();
    else stop = unlisten;
  });
  return () => {
    stopped = true;
    stop?.();
  };
}
