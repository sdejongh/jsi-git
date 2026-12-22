import i18n from "i18next";
import type { Issue } from "@/bindings/forge/Issue";
import { openDialog } from "@/components";
import { type Hosted, runOnPlatform } from "@/components/forge";
import { setIssueOpen } from "@/ipc/forge";
import type { RepoId } from "@/ipc/types";
import { CreateIssueDialog } from "./CreateIssueDialog";
import { IssueBranchDialog } from "./IssueBranchDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`issues:${key}`, values);

export const openCreate = (repoId: RepoId) => openDialog<number>(<CreateIssueDialog repoId={repoId} />);
export const openBranch = (hosted: Hosted, issue: Issue) =>
  openDialog(<IssueBranchDialog hosted={hosted} issue={issue} />);

export function setOpen(hosted: Hosted, { number }: Issue, open: boolean) {
  return runOnPlatform({
    place: hosted,
    title: text(open ? "reopen.running" : "close.running", { number }),
    run: () => setIssueOpen(hosted, number, open),
    success: text(open ? "reopen.done" : "close.done", { number }),
    reads: [["issues"]],
  });
}
