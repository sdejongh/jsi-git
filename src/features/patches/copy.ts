import i18n from "i18next";
import { toast } from "@/components";
import { type CommitTarget, reportError } from "@/extensions";
import { runConsole } from "@/ipc/console";
import { subscribe } from "@/ipc/events";
import type { RepoId } from "@/ipc/types";

/**
 * Puts commits in the clipboard as mails that `git am` accepts. No command of the backend gives the text of a
 * patch, so this goes through the console, with a command that only reads.
 */
export async function copyAsPatch(repoId: RepoId, commits: readonly CommitTarget[]): Promise<void> {
  const opId = crypto.randomUUID();
  let text = "";
  const stop = subscribe("console:output", (output) => {
    if (output.opId === opId && output.stream === "stdout") text += output.text;
  });
  try {
    const { exitCode, truncated } = await runConsole(
      repoId,
      opId,
      [
        "show",
        "--pretty=email",
        "--patch-with-stat",
        "--binary",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        ...commits.toReversed().map(({ sha }) => sha),
      ],
      false,
    );
    // Half a patch would not apply.
    if (exitCode !== 0 || truncated || text === "") {
      toast({
        tone: "danger",
        title: i18n.t("patches:copy.failed"),
        description: i18n.t(truncated ? "patches:copy.tooLong" : "patches:copy.failedHelp"),
      });
      return;
    }
    await navigator.clipboard.writeText(text);
    toast({ tone: "success", title: i18n.t("patches:copy.done", { count: commits.length }) });
  } catch (error) {
    reportError(error, repoId);
  } finally {
    stop();
  }
}
