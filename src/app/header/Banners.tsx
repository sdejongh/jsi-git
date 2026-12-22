import { GitMerge, Pause } from "lucide-react";
import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { Banner, Progress } from "@/components/Feedback";
import { showConflicts } from "@/extensions/actions";
import { ErrorBoundary } from "@/extensions/ErrorBoundary";
import { getRegistry } from "@/extensions/registry";
import { useBranches } from "@/ipc/branch";
import type { Operation, Repository } from "@/ipc/types";
import { useSettings } from "@/stores/settings";

/** The operation in progress first, then what features have to say. */
export function Banners({ repo }: { repo: Repository }) {
  const { banners, operationBanners } = getRegistry();
  const special = operationBanners.find((banner) => banner.kind === repo.operation?.kind);
  return (
    <>
      {repo.operation && (
        <ErrorBoundary>
          <Suspense>
            {special ? (
              <special.component repo={repo} />
            ) : (
              <OperationBanner repo={repo} operation={repo.operation} />
            )}
          </Suspense>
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

/** The branch at a commit, or the start of its id. */
function useCommitName(repoId: string): (oid: string | undefined) => string {
  const branches = useBranches(repoId).data;
  return (oid) => branches?.find((branch) => branch.sha === oid)?.name ?? oid?.slice(0, 8) ?? "";
}

/** Says what is unfinished. The features that know the operation replace it, to continue or abort. */
function OperationBanner({ repo, operation }: { repo: Repository; operation: Operation }) {
  const { t } = useTranslation("shell");
  const nameOf = useCommitName(repo.id);
  const mode = useSettings((state) => state.mode);
  const { kind, step, total } = operation;
  const blocked = repo.conflicts > 0;
  const values =
    kind === "rebase"
      ? { source: nameOf(operation.onto ?? undefined), target: operation.branch ?? "HEAD" }
      : { source: operation.commits.map(nameOf).join(", "), target: repo.branch ?? "HEAD" };
  return (
    <Banner
      tone={blocked ? "warning" : "info"}
      icon={blocked ? undefined : kind === "merge" ? GitMerge : Pause}
      title={t(`operation.${kind}`, values)}
      className="border-line border-b"
      actions={
        // In Guided the main button of the header already says so.
        blocked &&
        mode !== "guided" && (
          <Button size="sm" variant="primary" onClick={() => showConflicts(repo.id)}>
            {t("operation.resolve")}
          </Button>
        )
      }
    >
      {blocked && t("operation.conflicts", { count: repo.conflicts })}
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
