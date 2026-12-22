import { ArrowLeftRight } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CommandPreview, Dialog, EmptyState, formatCommand, IconButton, useDialogHandle } from "@/components";
import { RefPicker, toRevision, useRefs } from "@/components/refs";
import type { RepoId } from "@/ipc/types";
import { Comparison } from "./Comparison";
import { mainBranch } from "./model";

/** Two branches side by side: what each has that the other does not. */
export function CompareDialog({ repoId, left, right }: { repoId: RepoId; left?: string; right?: string }) {
  const { t } = useTranslation("branches");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const branches = refs.flatMap((ref) => ref.branch ?? []);
  const [base, setBase] = useState(left);
  const [head, setHead] = useState(right);
  const current = branches.find((branch) => branch.current)?.name ?? "HEAD";
  const headName = head ?? (base === current ? "" : current);
  const fallback = mainBranch(branches)?.name ?? "";
  const baseName = base ?? (fallback === headName ? "" : fallback);
  const ready = baseName.trim() !== "" && headName.trim() !== "";
  return (
    <Dialog open={open} onOpenChange={() => close()} title={t("compare.title")} size="xl" flush>
      <div className="flex h-[min(74vh,760px)] flex-col">
        <div className="flex shrink-0 items-center gap-2 px-6 pb-3 compact:px-4">
          <RefPicker
            repoId={repoId}
            value={baseName}
            onChange={setBase}
            label={t("compare.base")}
            className="flex-1"
          />
          <IconButton
            icon={ArrowLeftRight}
            label={t("compare.swap")}
            onClick={() => {
              setBase(headName);
              setHead(baseName);
            }}
          />
          <RefPicker
            repoId={repoId}
            value={headName}
            onChange={setHead}
            label={t("compare.head")}
            className="flex-1"
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col border-line border-t">
          {ready ? (
            <Comparison
              repoId={repoId}
              base={{ name: baseName, revision: toRevision(refs, baseName) }}
              head={{ name: headName, revision: toRevision(refs, headName) }}
              onNavigate={() => close()}
            />
          ) : (
            <EmptyState title={t("compare.choose")} />
          )}
        </div>
        <CommandPreview
          command={formatCommand("log", "--left-right", "--oneline", `${baseName}...${headName}`)}
          className="m-3 shrink-0"
        />
      </div>
    </Dialog>
  );
}
