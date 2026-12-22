import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  ErrorState,
  formatCommand,
  SkeletonRows,
  useDialogHandle,
} from "@/components";
import { pruneLfs } from "@/ipc/lfs";
import type { RepoId } from "@/ipc/types";
import { prune } from "./actions";

/** Shows what git-lfs would delete, then does it. Nothing brings the files back but the server. */
export function PruneDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("lfs");
  const { open, close } = useDialogHandle();
  const [verifies, setVerifies] = useState(true);
  const [report, setReport] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let isCurrent = true;
    pruneLfs(repoId, crypto.randomUUID(), true, false).then(
      (text) => isCurrent && setReport(text),
      (cause) => isCurrent && setError(cause),
    );
    return () => {
      isCurrent = false;
    };
  }, [repoId]);
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      size="lg"
      title={t("prune.title")}
      description={t("prune.help")}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button
            variant="danger"
            disabled={report === null}
            onClick={() => {
              close();
              void prune(repoId, verifies);
            }}
          >
            {t("prune.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Checkbox
          checked={verifies}
          onCheckedChange={setVerifies}
          label={t("prune.verify")}
          help={t("prune.verifyHelp")}
        />
        {error !== null ? (
          <ErrorState error={error} />
        ) : report === null ? (
          <SkeletonRows count={3} />
        ) : (
          <section>
            <h3 className="mb-1 font-medium text-muted text-sm">{t("prune.report")}</h3>
            <pre
              // biome-ignore lint/a11y/noNoninteractiveTabindex: scrolls with the keyboard
              tabIndex={0}
              className="max-h-60 select-text overflow-auto whitespace-pre-wrap rounded-control border border-line bg-sunken p-3 font-mono text-sm"
            >
              {report}
            </pre>
          </section>
        )}
        <CommandPreview command={formatCommand("lfs", "prune", verifies && "--verify-remote")} />
      </div>
    </Dialog>
  );
}
