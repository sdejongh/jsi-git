import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/app/settings/SettingsSection";
import type { RefFormat } from "@/bindings/RefFormat";
import { Badge, Button, ErrorState, SkeletonRows } from "@/components";
import { useRefFormat } from "@/ipc/plumbing";
import type { RepoId } from "@/ipc/types";
import { convertStorage } from "./actions";

const formats: RefFormat[] = ["files", "reftable"];

/** How the names of branches and tags are written on the disk. */
export function StorageTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("internals");
  const { data, error, refetch } = useRefFormat(repoId);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows count={3} />;
  return (
    <div className="mx-auto w-full max-w-[820px] p-pad">
      <SettingsSection title={t("storage.title")} description={t("storage.help")}>
        <ul className="flex flex-col gap-2">
          {formats.map((format) => (
            <li
              key={format}
              className="flex flex-wrap items-center gap-3 rounded-control border border-line bg-surface px-4 py-3 compact:py-1.5"
            >
              <div className="min-w-0 flex-1 basis-64">
                <p className="flex items-center gap-2 font-medium">
                  {t(`storage.${format}.label`)}
                  {data === format && <Badge tone="accent">{t("storage.used")}</Badge>}
                </p>
                <p className="text-pretty text-muted text-sm">{t(`storage.${format}.help`)}</p>
              </div>
              {data !== format && (
                <Button size="sm" onClick={() => void convertStorage(repoId, data, format)}>
                  {t("storage.open")}
                </Button>
              )}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-pretty text-muted text-sm">{t("storage.needs")}</p>
      </SettingsSection>
    </div>
  );
}
