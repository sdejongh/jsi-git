import i18n from "i18next";
import type { Hook } from "@/bindings/Hook";
import { confirmDestructive, toast } from "@/components";
import { runOperation } from "@/extensions";
import { createHookFromSample, deleteHook, disableHook, enableHook, readHook, writeHook } from "@/ipc/hooks";
import type { RepoId } from "@/ipc/types";
import { toEditor } from "@/stores/drafts";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`hooks:${key}`, values);

/** Restore points do not cover hooks: the Undo of the messages writes back what was read before. */
async function change(
  repoId: RepoId,
  run: () => Promise<unknown>,
  success: string,
  undo?: () => Promise<unknown>,
): Promise<boolean> {
  const isDone = await runOperation({
    repoId,
    title: text("changing"),
    run: async () => {
      await run();
      return true;
    },
    refresh: ["config"],
  });
  if (!isDone) return false;
  toast({
    tone: "success",
    title: success,
    onUndo: undo && (() => void change(repoId, undo, text("undone"))),
  });
  return true;
}

/** Turns a hook on or off. */
export const switchHook = (repoId: RepoId, { name }: Hook, isOn: boolean) =>
  change(
    repoId,
    () => (isOn ? enableHook(repoId, name) : disableHook(repoId, name)),
    text(isOn ? "turnedOn" : "turnedOff", { name }),
    () => (isOn ? disableHook(repoId, name) : enableHook(repoId, name)),
  );

/** The hook is on at once: that is what the button says. */
export async function createHook(
  repoId: RepoId,
  { name, state }: Hook,
  content: string,
  example: string,
): Promise<boolean> {
  const isExample = state === "sample" && toEditor(content) === toEditor(example);
  return change(
    repoId,
    () => (isExample ? createHookFromSample(repoId, name) : writeHook(repoId, name, content, true, true)),
    text("created", { name }),
    () => deleteHook(repoId, name, true),
  );
}

/** Saves a hook that exists. `shown` is what the user saw when starting to write. */
export async function saveHook(repoId: RepoId, hook: Hook, content: string, shown: string): Promise<boolean> {
  const { name } = hook;
  const before = await readHook(repoId, name);
  if (hook.isSymlink || before !== shown) {
    const isSure = await confirmDestructive({
      title: text("overwrite.title", { name }),
      description: text(hook.isSymlink ? "overwrite.link" : "overwrite.newer"),
      losses: [{ key: hook.path, label: <code>{hook.path}</code> }],
      confirmLabel: text("overwrite.confirm"),
    });
    if (!isSure) return false;
  }
  return change(
    repoId,
    () => writeHook(repoId, name, content, false, true),
    text("saved", { name }),
    // What is not text was not read exactly: it cannot be written back.
    before.includes("\ufffd") ? undefined : () => writeHook(repoId, name, before, false, true),
  );
}

export async function removeHook(repoId: RepoId, { name, state, isSymlink, path }: Hook): Promise<void> {
  const before = await readHook(repoId, name);
  // A link would come back as a file.
  const canUndo = !isSymlink && !before.includes("\ufffd");
  if (!canUndo) {
    const isSure = await confirmDestructive({
      title: text("remove.title", { name }),
      description: text("remove.help"),
      losses: [{ key: path, label: <code>{path}</code> }],
      confirmLabel: text("remove.confirm"),
    });
    if (!isSure) return;
  }
  await change(
    repoId,
    () => deleteHook(repoId, name, true),
    text("removed", { name }),
    canUndo ? () => writeHook(repoId, name, before, state === "active", true) : undefined,
  );
}
