import { useTranslation } from "react-i18next";
import {
  Button,
  Checkbox,
  Dialog,
  ErrorState,
  FilePath,
  SkeletonRows,
  Switch,
  useDialogHandle,
} from "@/components";
import { useRerereStatus } from "@/ipc/conflict";
import type { RepoId } from "@/ipc/types";
import { changeRerere, forgetRemembered } from "./actions";
import { displayPath } from "./model/paths";

/** What git calls rerere: it records how a conflict was resolved, and does it again next time. */
export function RememberedDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("conflicts");
  const { open, close } = useDialogHandle();
  const { data, error, refetch } = useRerereStatus(repoId);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("remembered.title")}
      description={t("remembered.help")}
      footer={<Button onClick={() => close()}>{t("remembered.close")}</Button>}
    >
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data ? (
        <SkeletonRows count={3} />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{t("remembered.enable")}</div>
              <div className="text-pretty text-muted text-sm">{t("remembered.enableHelp")}</div>
            </div>
            <Switch
              checked={data.isEnabled}
              ariaLabel={t("remembered.enable")}
              onCheckedChange={(enabled) => void changeRerere(repoId, enabled, data.autoUpdate)}
            />
          </div>
          <Checkbox
            checked={data.autoUpdate}
            disabled={!data.isEnabled}
            onCheckedChange={(auto) => void changeRerere(repoId, data.isEnabled, auto)}
            label={t("remembered.auto")}
            help={t("remembered.autoHelp")}
          />
          <section>
            <h3 className="font-medium">{t("remembered.files")}</h3>
            {data.recording.length === 0 ? (
              <p className="mt-1 text-muted text-sm">{t("remembered.none")}</p>
            ) : (
              <ul className="mt-1.5 divide-y divide-line rounded-control border border-line">
                {data.recording.map((path) => (
                  <li key={path} className="flex items-center gap-3 py-1.5 pr-1.5 pl-3">
                    <FilePath path={displayPath(path)} className="flex-1" />
                    <Button
                      size="sm"
                      aria-label={t("remembered.forgetName", { name: displayPath(path) })}
                      onClick={() => void forgetRemembered(repoId, [path])}
                    >
                      {t("remembered.forget")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Dialog>
  );
}
