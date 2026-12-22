import { create } from "zustand";
import type { DaemonOptions } from "@/bindings/DaemonOptions";
import { reportError } from "@/extensions";
import { normalizeError } from "@/ipc/errors";
import { subscribe } from "@/ipc/events";
import { serve } from "@/ipc/interop";
import { cancelOperation } from "@/ipc/operation";
import type { RepoId } from "@/ipc/types";

interface Sharing {
  opId: string;
  /** Null until it accepts connections. */
  url: string | null;
  canPush: boolean;
  /** Reachable from other computers. */
  isOpen: boolean;
}

/** Repositories shared by this window. Not an operation of the header: it lasts, and blocks nothing. */
export const useSharing = create<Record<RepoId, Sharing | undefined>>(() => ({}));

export async function share(repoId: RepoId, options: DaemonOptions): Promise<void> {
  if (useSharing.getState()[repoId]) return;
  const opId = crypto.randomUUID();
  const sharing: Sharing = {
    opId,
    url: null,
    canPush: options.allowPush ?? false,
    isOpen: options.listen !== undefined,
  };
  useSharing.setState({ [repoId]: sharing });
  const stopListening = subscribe("daemon:ready", (ready) => {
    if (ready.opId === opId) useSharing.setState({ [repoId]: { ...sharing, url: ready.url } });
  });
  try {
    await serve(repoId, options, opId);
  } catch (cause) {
    const error = normalizeError(cause);
    if (error.kind !== "cancelled") reportError(error, repoId);
  } finally {
    stopListening();
    useSharing.setState({ [repoId]: undefined });
  }
}

export async function stopSharing(repoId: RepoId): Promise<void> {
  const sharing = useSharing.getState()[repoId];
  if (sharing) await cancelOperation(sharing.opId).catch((error: unknown) => reportError(error, repoId));
}
