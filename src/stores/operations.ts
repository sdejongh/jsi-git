import { create } from "zustand";
import type { GitError } from "@/ipc/errors";
import { subscribe } from "@/ipc/events";
import type { GitCommandEvent, RepoId } from "@/ipc/types";

export interface Operation {
  opId: string;
  repoId: RepoId | null;
  title: string;
  command: string | null;
  status: "running" | "done" | "failed" | "cancelled";
  phase: string | null;
  percent: number | null;
  startedAt: number;
  endedAt: number | null;
  error: GitError | null;
}

interface OperationsState {
  operations: Operation[];
  commands: GitCommandEvent[];
  start: (operation: Pick<Operation, "opId" | "repoId" | "title" | "command">) => void;
  finish: (opId: string, status: Exclude<Operation["status"], "running">, error?: GitError) => void;
  clear: () => void;
}

const maxOperations = 100;
const maxCommands = 1000;

/** Operations started from the interface and the git commands the backend ran, newest first. */
export const useOperations = create<OperationsState>((set) => ({
  operations: [],
  commands: [],
  start: (operation) =>
    set((state) => ({
      operations: [
        {
          ...operation,
          status: "running" as const,
          phase: null,
          percent: null,
          startedAt: Date.now(),
          endedAt: null,
          error: null,
        },
        ...state.operations,
      ].slice(0, maxOperations),
    })),
  finish: (opId, status, error) =>
    set((state) => ({
      operations: state.operations.map((operation) =>
        operation.opId === opId
          ? { ...operation, status, endedAt: Date.now(), error: error ?? null }
          : operation,
      ),
    })),
  clear: () =>
    set((state) => ({ operations: state.operations.filter((op) => op.status === "running"), commands: [] })),
}));

/** The operation running in a repository, if any. */
export function useRunningOperation(repoId: RepoId | null): Operation | undefined {
  return useOperations((state) =>
    state.operations.find((op) => op.status === "running" && op.repoId === repoId),
  );
}

/** Connects `op:progress` and `git:command` to the store. Called once at startup. */
export function watchOperations(): () => void {
  const stopProgress = subscribe("op:progress", ({ opId, phase, percent }) =>
    useOperations.setState((state) => ({
      operations: state.operations.map((op) => (op.opId === opId ? { ...op, phase, percent } : op)),
    })),
  );
  const stopCommands = subscribe("git:command", (command) =>
    useOperations.setState((state) => ({ commands: [command, ...state.commands].slice(0, maxCommands) })),
  );
  return () => {
    stopProgress();
    stopCommands();
  };
}
