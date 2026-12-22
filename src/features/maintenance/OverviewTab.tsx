import { CircleCheck, Clock, Sparkles, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/app/settings/SettingsSection";
import type { ObjectCounts } from "@/bindings/ObjectCounts";
import { Button, cn, ErrorState, openDialog, SkeletonRows } from "@/components";
import { formatBytes } from "@/components/diff/images";
import { useObjectCounts } from "@/ipc/maint";
import type { RepoId } from "@/ipc/types";
import { isActive, useOperations } from "@/stores/operations";
import { cleanUp } from "./actions";
import { DeleteUnusedDialog } from "./DeleteUnusedDialog";
import { sizeOf, tidinessOf } from "./model";

const verdicts = {
  tidy: { icon: CircleCheck, className: "text-added" },
  soon: { icon: Clock, className: "text-modified" },
  untidy: { icon: TriangleAlert, className: "text-conflict" },
};

export function OverviewTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const { data, error, refetch } = useObjectCounts(repoId);
  const isRunning = useOperations((state) =>
    state.operations.some(
      (item) => item.repoId === repoId && isActive(item) && item.title === t("cleanUp.running"),
    ),
  );
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows count={4} />;
  const tidiness = tidinessOf(data);
  const { icon: Icon, className } = verdicts[tidiness];
  return (
    <div className="mx-auto w-full max-w-[820px] p-pad">
      <section className="mb-8 rounded-panel border border-line bg-surface p-5 compact:mb-5 compact:p-3">
        <div className="flex flex-wrap items-center gap-4">
          <Icon className={cn("size-7 shrink-0", className)} aria-hidden />
          <div className="min-w-0 flex-1 basis-64">
            <h3 className="font-semibold text-lg">{t(`tidiness.${tidiness}.title`)}</h3>
            <p className="text-pretty text-muted">{t(`tidiness.${tidiness}.help`)}</p>
          </div>
          <Button
            variant={tidiness === "tidy" ? "secondary" : "primary"}
            icon={Sparkles}
            loading={isRunning}
            onClick={() => void cleanUp(repoId)}
          >
            {t("cleanUp.action")}
          </Button>
        </div>
        <p className="mt-3 text-pretty text-muted text-sm">{t("cleanUp.help")}</p>
        <Numbers counts={data} />
      </section>
      <SettingsSection title={t("unused.title")} description={t("unused.help")}>
        <Button onClick={() => void openDialog(<DeleteUnusedDialog repoId={repoId} />)}>
          {t("unused.open")}
        </Button>
      </SettingsSection>
    </div>
  );
}

function Numbers({ counts }: { counts: ObjectCounts }) {
  const { t, i18n } = useTranslation("maintenance");
  const { loose, inPack, packs, garbage } = counts;
  const number = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
  return (
    <dl className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-6 gap-y-3 border-line border-t pt-4 compact:mt-2.5 compact:pt-2.5">
      <Figure label={t("size.total")} help={t("size.totalHelp")}>
        {formatBytes(sizeOf(counts), i18n.language)}
      </Figure>
      <Figure label={t("size.objects")} help={t("size.objectsHelp", { packs: number(packs), count: packs })}>
        {number(loose + inPack)}
      </Figure>
      <Figure label={t("size.loose")} help={t("size.looseHelp")}>
        {number(loose)}
      </Figure>
      {garbage > 0 && (
        <Figure label={t("size.garbage")} help={t("size.garbageHelp")}>
          {number(garbage)}
        </Figure>
      )}
    </dl>
  );
}

function Figure({ label, help, children }: { label: string; help: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted text-sm">{label}</dt>
      <dd className="font-semibold text-xl tabular-nums">{children}</dd>
      <dd className="text-pretty text-sm text-subtle">{help}</dd>
    </div>
  );
}
