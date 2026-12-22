import { GitCompareArrows, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Banner, Button, formatCommand, openDialog } from "@/components";
import { runOperation, undoOperation } from "@/extensions";
import { useUndoState } from "@/ipc/operation";
import { resetTo } from "@/ipc/reset";
import type { Repository } from "@/ipc/types";
import { canCompare, type RebaseRecord, useRebaseHistory } from "@/sequencer/rebases";
import { everything } from "@/sequencer/run";
import { CompareDialog } from "./CompareDialog";

/** Stays until something else happens on the branch, so that the way back is always in sight. */
export function ResultBanner({ repo }: { repo: Repository }) {
  const record = useRebaseHistory((state) => state.last[repo.id]);
  if (!record?.after || record.after !== repo.headSha || repo.operation !== null) return null;
  return <Result repo={repo} record={record} />;
}

function Result({ repo, record }: { repo: Repository; record: RebaseRecord }) {
  const { t } = useTranslation("rebase-result");
  const journal = useUndoState(repo.id).data;
  // A rebase that stopped left one restore point for each part: the first one alone is not enough.
  const isWhole = journal?.undo?.operation === "rebase";
  const goBack = () =>
    isWhole
      ? undoOperation(repo.id)
      : runOperation({
          repoId: repo.id,
          title: t("goingBack"),
          command: formatCommand("reset", "--keep", record.before.slice(0, 8)),
          run: (opId) => resetTo(repo.id, "keep", record.before, opId),
          success: t("wentBack", { branch: record.branch ?? "HEAD" }),
          undoable: true,
          refresh: everything,
        });
  return (
    <Banner
      tone="success"
      className="border-line border-b"
      title={t("done", { branch: record.branch ?? "HEAD" })}
      onDismiss={() => useRebaseHistory.getState().forget(repo.id)}
      actions={
        <>
          {canCompare(record) && (
            <Button
              size="sm"
              icon={GitCompareArrows}
              onClick={() => void openDialog(<CompareDialog repoId={repo.id} record={record} />)}
            >
              {t("compare")}
            </Button>
          )}
          <Button size="sm" icon={Undo2} onClick={() => void goBack()}>
            {t(isWhole ? "undo" : "goBack")}
          </Button>
        </>
      }
    >
      {t("kept")}
    </Banner>
  );
}
