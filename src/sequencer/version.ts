import i18n from "i18next";
import { toast } from "@/components";
import { useAppInfo } from "@/ipc/app";
import type { GitError } from "@/ipc/errors";

/** The backend says which version a feature needs only in the text of the error. */
const pattern = /needs git (\d+\.\d+) or later, and git (\S+) is installed/;

/** Says which version of git is needed, or which part of it is missing. False for any other error. */
export function explainVersion(error: GitError): boolean {
  const [, command] = /'git ([\w-]+)' is not installed/.exec(error.message) ?? [];
  if (error.kind === "unsupported" && command) {
    toast({
      tone: "danger",
      title: i18n.t("sequencer:version.command", { command: `git ${command}` }),
      description: i18n.t("sequencer:version.commandHelp"),
    });
    return true;
  }
  const [, needed, installed] = pattern.exec(error.message) ?? [];
  if (error.kind !== "unsupported" || !needed) return false;
  toast({
    tone: "danger",
    title: i18n.t("sequencer:version.title", { version: needed }),
    description: i18n.t("sequencer:version.help", { version: installed }),
  });
  return true;
}

/** Whether the installed git is recent enough. True until it is known. */
export function useGitAtLeast(major: number, minor: number): boolean {
  const git = useAppInfo().data?.git;
  if (git?.type !== "found") return true;
  const [ownMajor = 0, ownMinor = 0] = git.version.split(".").map(Number);
  return ownMajor > major || (ownMajor === major && ownMinor >= minor);
}
