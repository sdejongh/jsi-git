import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Badge, ErrorState, SkeletonRows } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRemotes } from "@/ipc/remote";
import { useRepository, useRepositoryInfo } from "@/ipc/repo";

export default function RepoInfoView({ repoId }: ViewProps) {
  const { t } = useTranslation("repo-info");
  const repo = useRepository(repoId);
  const { data, error, isPending, refetch } = useRepositoryInfo(repoId);
  const remotes = useRemotes(repoId).data ?? [];
  if (isPending) return <SkeletonRows />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!repo) return null;
  const none = <span className="text-subtle">{t("none")}</span>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-surface">
      <div className="max-w-3xl p-6 compact:p-3">
        <h2 className="font-semibold text-xl">{repo.name}</h2>
        <dl className="mt-4">
          <Row label={t("path")}>
            <code className="select-text break-all">{repo.path}</code>
          </Row>
          <Row label={t("gitDir")}>
            <code className="select-text break-all">{data.gitDir}</code>
          </Row>
          <Row label={t("branch")}>{repo.branch ?? none}</Row>
          <Row label={t("upstream")}>{repo.upstream ?? none}</Row>
          <Row label={t("format")}>
            <Badge>{data.objectFormat === "sha1" ? "SHA-1" : "SHA-256"}</Badge>
          </Row>
          <Row label={t("remotes")}>
            {remotes.length === 0
              ? none
              : remotes.map((remote) => (
                  <div key={remote.name} className="flex flex-wrap items-baseline gap-x-3">
                    <span className="font-medium">{remote.name}</span>
                    <code className="select-text whitespace-pre-wrap break-all text-muted">
                      {remote.urls.join("\n")}
                    </code>
                  </div>
                ))}
          </Row>
        </dl>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[170px_1fr] gap-4 border-line border-b py-3 last:border-0 compact:py-1.5">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}
