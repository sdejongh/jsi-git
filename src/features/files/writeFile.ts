import i18n from "i18next";
import { confirmDestructive, displayPath } from "@/components";
import { runOperation } from "@/extensions";
import { isErrorKind } from "@/ipc/errorKind";
import type { RepoId } from "@/ipc/types";

/**
 * Writes a file somewhere on the computer. Nothing is replaced without asking: the first attempt refuses an
 * existing file, and Undo could not bring it back.
 */
export async function writeOutside(options: {
  repoId: RepoId;
  title: string;
  command: string;
  destination: string;
  success: string;
  write: (overwrite: boolean, opId: string) => Promise<void>;
}): Promise<boolean> {
  const { repoId, title, command, destination, success, write } = options;
  const attempt = async (overwrite: boolean) => {
    let outcome: "done" | "exists" | "failed" = "failed";
    await runOperation({
      repoId,
      title,
      command,
      success,
      run: async (opId) => {
        await write(overwrite, opId);
        outcome = "done";
      },
      onError: (error) => {
        if (overwrite || !isErrorKind(error, "alreadyExists")) return false;
        outcome = "exists";
        return true;
      },
    });
    return outcome as "done" | "exists" | "failed";
  };
  const first = await attempt(false);
  if (first !== "exists") return first === "done";
  const confirmed = await confirmDestructive({
    title: i18n.t("files:replace.title"),
    description: i18n.t("files:replace.description"),
    losses: [{ key: destination, label: displayPath(destination) }],
    confirmLabel: i18n.t("files:replace.confirm"),
  });
  return confirmed && (await attempt(true)) === "done";
}
