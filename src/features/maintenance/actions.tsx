import i18n from "i18next";
import { confirmDestructive, formatCommand } from "@/components";
import { formatBytes } from "@/components/diff/images";
import { runOperation } from "@/extensions";
import { countObjects, runGc } from "@/ipc/maint";
import type { RepoId } from "@/ipc/types";
import { gcCommand, sizeOf } from "./model";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`maintenance:${key}`, values);

/** Runs something that returns nothing, and says whether it worked. */
export async function act(
  repoId: RepoId,
  title: string,
  command: string,
  run: (opId: string) => Promise<unknown>,
  success: string,
): Promise<boolean> {
  const isDone = await runOperation({
    repoId,
    title,
    command,
    run: async (opId) => {
      await run(opId);
      return true;
    },
    success,
    refresh: ["refs", "config"],
  });
  return isDone ?? false;
}

const keepAll = { prune: "never", keepReflogs: true };

/** The one cleanup that needs no question: it packs everything, and keeps even what nothing leads to. */
export async function cleanUp(repoId: RepoId): Promise<void> {
  const size = (bytes: number) => formatBytes(bytes, i18n.language);
  await runOperation({
    repoId,
    title: text("cleanUp.running"),
    command: gcCommand(keepAll),
    run: async (opId) => {
      const before = await countObjects(repoId);
      await runGc(repoId, keepAll, false, opId);
      return { before: sizeOf(before), after: sizeOf(await countObjects(repoId)) };
    },
    success: ({ before, after }) =>
      after < before
        ? text("cleanUp.smaller", { before: size(before), after: size(after) })
        : text("cleanUp.done", { size: size(after) }),
    refresh: ["refs"],
  });
}

/** What no Undo can bring back, once deleted. */
export const confirmDeletion = (title: string, confirmLabel: string, command: string) =>
  confirmDestructive({
    title,
    description: text("unused.risk"),
    lossesTitle: text("unused.lost"),
    losses: [
      { key: "commits", label: text("unused.lostCommits"), detail: text("unused.lostCommitsHelp") },
      { key: "files", label: text("unused.lostFiles") },
    ],
    confirmLabel,
    command,
    acknowledge: text("unused.acknowledge"),
  });
