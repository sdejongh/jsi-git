import { create } from "zustand";
import type { GitError } from "@/ipc/errors";
import { subscribe } from "@/ipc/events";
import { clearCommands, listCommands, listOperations } from "@/ipc/operation";
import type { LoggedCommand, OpInfo, RepoId } from "@/ipc/types";

export interface Operation {
  opId: string;
  repoId: RepoId | null;
  title: string;
  command: string | null;
  /** "queued" while another operation runs on the same repository. */
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  /** Started by the application itself, such as the regular fetch: it does not occupy the user. */
  background: boolean;
  phase: string | null;
  percent: number | null;
  /** Size and speed of a transfer, as git words them. */
  throughput: string | null;
  startedAt: number;
  endedAt: number | null;
  error: GitError | null;
}

interface OperationsState {
  /** Newest first. */
  operations: Operation[];
  /** Newest first. */
  commands: LoggedCommand[];
  start: (operation: Pick<Operation, "opId" | "repoId" | "title" | "command">) => void;
  finish: (opId: string, status: "done" | "failed" | "cancelled", error?: GitError) => void;
  clear: () => void;
}

const maxOperations = 100;
const maxCommands = 1000;

export const isActive = ({ status }: Operation) => status === "running" || status === "queued";

/** Changes something, unlike what the interface reads to fill the screen. */
export const isWrite = ({ isInternal, record }: LoggedCommand) => !isInternal && record.mode === "write";

/** Operations started from the interface, those of the background, and the git commands the backend ran. */
export const useOperations = create<OperationsState>((set) => {
  const add = (operation: Partial<Operation> & Pick<Operation, "opId" | "repoId" | "title" | "command">) =>
    set((state) => ({
      operations: [
        {
          status: "running" as const,
          background: false,
          phase: null,
          percent: null,
          throughput: null,
          startedAt: Date.now(),
          endedAt: null,
          error: null,
          ...operation,
        },
        ...state.operations,
      ].slice(0, maxOperations),
    }));
  return {
    operations: [],
    commands: [],
    start: add,
    finish: (opId, status, error) =>
      set((state) => ({
        operations: state.operations.map((operation) =>
          operation.opId === opId
            ? { ...operation, status, endedAt: Date.now(), error: error ?? null }
            : operation,
        ),
      })),
    clear: () => {
      set((state) => ({
        operations: state.operations.filter(isActive),
        commands: state.commands.filter(({ record }) => record.result === null),
      }));
      void clearCommands().catch(() => {});
    },
  };
});

/** The operation of the user in a repository, if one is running or waiting. */
export function useRunningOperation(repoId: RepoId | null): Operation | undefined {
  return useOperations((state) =>
    state.operations.find((op) => op.repoId === repoId && isActive(op) && !op.background),
  );
}

/** Whether the application is fetching this repository on its own. */
export function useBackgroundFetch(repoId: RepoId): boolean {
  return useOperations((state) =>
    state.operations.some((op) => op.repoId === repoId && op.background && isActive(op)),
  );
}

const backgroundFetch = "fetch_in_background";

/** `titleOf` words an operation that did not start here, from its name. */
function onState(info: OpInfo, titleOf: (name: string) => string): void {
  const { operations } = useOperations.getState();
  const { opId, repoId, name, status, startedAt } = info;
  const ended: Operation["status"] = status === "succeeded" ? "done" : status;
  const values = {
    status: ended,
    ...(status === "queued" || status === "running" ? {} : { endedAt: Date.now() }),
  };
  if (operations.some((op) => op.opId === opId)) {
    useOperations.setState({
      operations: operations.map((op) => (op.opId === opId ? { ...op, ...values } : op)),
    });
    return;
  }
  // The interface knows what it started. The backend gives an id to the rest too: only the regular fetch
  // is worth a line.
  if (name !== backgroundFetch) return;
  adopt({ opId, repoId, startedAt, title: titleOf(name), background: true, ...values });
}

function adopt(operation: Partial<Operation> & Pick<Operation, "opId" | "repoId" | "title">): void {
  useOperations.getState().start({ command: null, ...operation });
}

function onCommand(command: LoggedCommand): void {
  const { commands } = useOperations.getState();
  const index = commands.findIndex(({ record }) => record.id === command.record.id);
  useOperations.setState({
    commands: index === -1 ? [command, ...commands].slice(0, maxCommands) : commands.with(index, command),
  });
}

/** Connects the events of the backend to the store. Called once at startup. */
export async function watchOperations(titleOf: (name: string) => string): Promise<void> {
  subscribe("op:progress", ({ opId, phase, percent, throughput }) =>
    useOperations.setState((state) => ({
      operations: state.operations.map((op) =>
        op.opId === opId ? { ...op, phase, percent, throughput } : op,
      ),
    })),
  );
  subscribe("op:state", (info) => onState(info, titleOf));
  subscribe("git:command", onCommand);
  // What happened before the page could listen, for example before it was reloaded.
  const [running, commands] = await Promise.all([listOperations(), listCommands()]);
  for (const { opId, repoId, name, status, startedAt } of running) {
    if (useOperations.getState().operations.some((op) => op.opId === opId)) continue;
    adopt({
      opId,
      repoId,
      startedAt,
      title: titleOf(name),
      background: name === backgroundFetch,
      status: status === "queued" ? "queued" : "running",
    });
  }
  for (const command of commands.toReversed()) onCommand(command);
}
