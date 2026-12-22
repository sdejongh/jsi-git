let report: (error: unknown) => void = () => {};

/** Set once at startup, because showing an error needs the rest of the interface. */
export function onWriteError(handler: (error: unknown) => void): void {
  report = handler;
}

/**
 * Saves changes that the interface has already shown. Calls go one after the other; while some are on
 * their way, `isBusy()` tells to ignore what the backend reports, which is older than the screen. `reload`
 * brings back what was really saved, at the end when it matters.
 */
export function createWriter(reload: () => Promise<unknown>) {
  let waiting = 0;
  let last: Promise<unknown> = Promise.resolve();
  const write = (save: () => Promise<unknown>): Promise<void> => {
    waiting++;
    const result = last
      .then(save)
      .catch((error: unknown) => report(error))
      .then(async () => {
        waiting--;
        if (waiting === 0) await reload().catch(() => {});
      });
    last = result;
    return result;
  };
  return { write, isBusy: () => waiting > 0 };
}
