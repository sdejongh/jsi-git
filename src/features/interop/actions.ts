import i18n from "i18next";
import { confirmDestructive } from "@/components";
import { runOperation } from "@/extensions";
import type { RepoId } from "@/ipc/types";
import { useWorkspace } from "@/stores/workspace";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`interop:${key}`, values);

/** Makes a repository out of another system, and opens it. */
export async function bring(
  from: string,
  command: string,
  run: (opId: string) => Promise<RepoId>,
): Promise<boolean> {
  const repoId = await runOperation({
    repoId: null,
    title: text("bringing", { from }),
    command,
    run,
    success: text("brought", { from }),
  });
  if (!repoId) return false;
  useWorkspace.getState().openTab(repoId);
  return true;
}

export interface Exchange {
  repoId: RepoId;
  title: string;
  command: string;
  run: (opId: string) => Promise<string>;
  /** Moves the current branch, which has a restore point. */
  undoable?: boolean;
}

/** Returns what the program printed. */
export const exchange = ({ repoId, title, command, run, undoable = false }: Exchange) =>
  runOperation({
    repoId,
    title,
    command,
    run,
    success: text("finished", { title }),
    undoable,
    refresh: ["refs", "status"],
  });

/** What is on the server stays there: Undo only covers this computer. */
export const confirmPublish = (to: string, printed: string, command: string) =>
  confirmDestructive({
    title: text("publish.title", { to }),
    description: text("publish.help", { to }),
    lossesTitle: text("publish.list"),
    losses: printed
      .split("\n")
      .filter((line) => line.trim())
      .map((line, i) => ({ key: String(i), label: line })),
    confirmLabel: text("publish.confirm"),
    command,
  });
