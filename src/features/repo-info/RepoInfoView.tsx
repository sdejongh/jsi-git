import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Badge, ErrorState, Explain, SkeletonRows } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRepository } from "@/ipc/repo";
import { useRepoDetails } from "./useRepoDetails";

export default function RepoInfoView({ repoId }: ViewProps) {
  const { t, i18n } = useTranslation("repo-info");
  const repo = useRepository(repoId);
  const { data, error, isPending, refetch } = useRepoDetails(repoId);
  if (isPending) return <SkeletonRows />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!repo) return null;
  const size = new Intl.NumberFormat(i18n.language, {
    style: "unit",
    unit: "megabyte",
    maximumFractionDigits: 1,
  });
  const none = <span className="text-subtle">{t("none")}</span>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-surface">
      <div className="max-w-3xl p-6 compact:p-3">
        <h2 className="font-semibold text-xl">{repo.name}</h2>
        <dl className="mt-4">
          <Row label={t("path")}>
            <code className="select-text break-all">{repo.path}</code>
          </Row>
          <Row label={t("identity")}>
            {data.userName ? `${data.userName} <${data.userEmail ?? ""}>` : none}
            <Explain className="mt-0.5">{t("identityHelp")}</Explain>
          </Row>
          <Row label={t("defaultBranch")}>{data.defaultBranch ?? none}</Row>
          <Row label={t("commits")}>{data.commitCount.toLocaleString(i18n.language)}</Row>
          <Row label={t("size")}>{size.format(data.objectsSize / 1_000_000)}</Row>
          <Row label={t("format")}>
            <Badge>{data.objectFormat === "sha1" ? "SHA-1" : "SHA-256"}</Badge>
          </Row>
          <Row label={t("remotes")}>
            {data.remotes.length === 0
              ? none
              : data.remotes.map((remote) => (
                  <div key={remote.name} className="flex flex-wrap items-baseline gap-x-3">
                    <span className="font-medium">{remote.name}</span>
                    <code className="select-text break-all text-muted">{remote.fetchUrl}</code>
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
