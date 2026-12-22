import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FsckReport } from "@/bindings/FsckReport";
import {
  Banner,
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Field,
  Progress,
  Select,
  useDialogHandle,
} from "@/components";
import { navigate, reportError } from "@/extensions";
import { checkIntegrity, runGc } from "@/ipc/maint";
import { cancelOperation } from "@/ipc/operation";
import type { RepoId } from "@/ipc/types";
import { act } from "./actions";
import { type Age, ageKey, ages, gcCommand } from "./model";

/** Deletes for good what nothing leads to any more. Says what that is before, and where to look at it. */
export function DeleteUnusedDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const { open, close } = useDialogHandle();
  const [age, setAge] = useState<Age>("2.weeks.ago");
  const [isSure, setSure] = useState(false);
  const [report, setReport] = useState<FsckReport | null>(null);

  useEffect(() => {
    const opId = crypto.randomUUID();
    let isOpen = true;
    checkIntegrity(repoId, { unreachable: true, connectivityOnly: true }, opId).then(
      (found) => isOpen && setReport(found),
      (error) => isOpen && reportError(error, repoId),
    );
    return () => {
      isOpen = false;
      void cancelOperation(opId).catch(() => {});
    };
  }, [repoId]);

  const count = (kind: string | null) =>
    report?.findings.filter(
      (finding) => finding.issue === "unreachable" && (!kind || finding.objectKind === kind),
    ).length ?? 0;
  const commits = count("commit");
  const all = count(null);
  const isNothing = report !== null && all === 0;
  const options = { prune: age, keepReflogs: true };
  const command = gcCommand(options);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("unused.title")}
      description={t("unused.explain")}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button
            variant="danger"
            disabled={!isSure || !report || isNothing}
            onClick={() => {
              close();
              void act(
                repoId,
                t("unused.running"),
                command,
                (opId) => runGc(repoId, options, true, opId),
                t("unused.done"),
              );
            }}
          >
            {t("unused.confirm")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <div role="status">
          {!report ? (
            <>
              <p className="mb-2 text-muted">{t("unused.counting")}</p>
              <Progress value={null} label={t("unused.counting")} />
            </>
          ) : isNothing ? (
            <p>{t("unused.nothing")}</p>
          ) : (
            <p>
              {t("unused.found", { count: all })}{" "}
              <strong>
                {commits > 0 ? t("unused.foundCommits", { count: commits }) : t("unused.noCommit")}
              </strong>
            </p>
          )}
        </div>
        {commits > 0 && (
          <Banner
            tone="warning"
            className="rounded-control"
            title={t("unused.warning")}
            actions={
              <Button
                size="sm"
                onClick={() => {
                  close();
                  navigate("reflog", { tab: "lost" }, repoId);
                }}
              >
                {t("unused.look")}
              </Button>
            }
          >
            {t("unused.risk")}
          </Banner>
        )}
        {!isNothing && (
          <>
            <Field label={t("unused.age")} help={t("unused.ageHelp")}>
              <Select
                value={age}
                onValueChange={(value) => setAge(value as Age)}
                options={ages.map((value) => ({ value, label: t(`age.${ageKey(value)}`) }))}
              />
            </Field>
            <Checkbox checked={isSure} onCheckedChange={setSure} label={t("unused.acknowledge")} />
            <CommandPreview command={command} />
          </>
        )}
      </div>
    </Dialog>
  );
}
