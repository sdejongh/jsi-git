import { GitMerge, Pause } from "lucide-react";
import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { formatCommand } from "@/components/CommandPreview";
import { Banner, Progress } from "@/components/Feedback";
import { navigate, runOperation } from "@/extensions/actions";
import { ErrorBoundary } from "@/extensions/ErrorBoundary";
import { getRegistry } from "@/extensions/registry";
import { abortOperation, continueOperation, skipOperation } from "@/ipc/operation";
import type { OperationKind, RepoSummary } from "@/ipc/types";
import { useSettings } from "@/stores/settings";

/** The operation in progress first, then what features have to say. */
export function Banners({ repo }: { repo: RepoSummary }) {
  const { banners, operationBanners } = getRegistry();
  const special = operationBanners.find((banner) => banner.kind === repo.operation?.kind);
  return (
    <>
      {repo.operation && (
        <ErrorBoundary>
          <Suspense>{special ? <special.component repo={repo} /> : <OperationBanner repo={repo} />}</Suspense>
        </ErrorBoundary>
      )}
      {banners.map(({ id, component: Component }) => (
        <ErrorBoundary key={id} fallback={null}>
          <Suspense>
            <Component repo={repo} />
          </Suspense>
        </ErrorBoundary>
      ))}
    </>
  );
}

const gitCommands: Record<OperationKind, string> = {
  merge: "merge",
  rebase: "rebase",
  cherryPick: "cherry-pick",
  revert: "revert",
  bisect: "bisect",
  am: "am",
};
const canSkip: OperationKind[] = ["rebase", "cherryPick", "revert", "am"];
const refresh = ["status", "refs", "operation"] as const;

function OperationBanner({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation("shell");
  const mode = useSettings((state) => state.mode);
  const { operation } = repo;
  if (!operation) return null;
  const { kind, conflicts, step, total } = operation;
  const values = { source: operation.source, target: operation.target };
  const blocked = conflicts > 0;
  const run = (action: "continue" | "skip" | "abort") =>
    void runOperation({
      repoId: repo.id,
      title: t(`operation.${action}`),
      command: formatCommand(gitCommands[kind], `--${action}`),
      run: () => {
        if (action === "abort") return abortOperation(repo.id);
        return action === "skip" ? skipOperation(repo.id) : continueOperation(repo.id);
      },
      success: action === "abort" ? t("operation.aborted") : undefined,
      undoable: action === "abort",
      refresh: [...refresh],
    });
  return (
    <Banner
      tone={blocked ? "warning" : "info"}
      icon={blocked ? undefined : kind === "merge" ? GitMerge : Pause}
      title={t(`operation.${kind}`, values)}
      className="border-line border-b"
      actions={
        <>
          {/* In Guided the main button of the header already says so. */}
          {blocked && mode !== "guided" && (
            <Button size="sm" variant="primary" onClick={() => navigate("changes")}>
              {t("operation.resolve")}
            </Button>
          )}
          {!blocked && (
            <Button size="sm" variant="primary" onClick={() => run("continue")}>
              {t("operation.continue")}
            </Button>
          )}
          {canSkip.includes(kind) && (
            <Button size="sm" onClick={() => run("skip")}>
              {t("operation.skip")}
            </Button>
          )}
          <Button size="sm" onClick={() => run("abort")}>
            {t("operation.abort")}
          </Button>
        </>
      }
    >
      {blocked ? t("operation.conflicts", { count: conflicts }) : t("operation.ready")}
      {step !== null && total !== null && (
        <span className="mt-1.5 flex items-center gap-2.5 text-muted text-sm">
          <span className="tabular whitespace-nowrap">{t("operation.step", { step, total })}</span>
          <Progress
            className="max-w-48"
            value={(step / total) * 100}
            label={t("operation.step", { step, total })}
          />
        </span>
      )}
    </Banner>
  );
}
