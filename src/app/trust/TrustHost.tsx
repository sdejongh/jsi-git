import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { reportError } from "@/extensions/actions";
import { useAppInfo } from "@/ipc/app";
import { describeError, normalizeError } from "@/ipc/errors";
import { appKey } from "@/ipc/queries";
import { getPrograms, trustRepository, useRepository } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { useWorkspace } from "@/stores/workspace";

/**
 * Asks whether to trust the repository of the active tab, however it was opened. The backend runs nothing in
 * it before the answer.
 */
export function TrustHost() {
  const repo = useRepository(useWorkspace((state) => state.activeTab));
  const git = useAppInfo().data?.git;
  if (!repo || repo.missing || repo.trusted || git?.type === "unusable") return null;
  return <TrustDialog key={repo.id} repo={repo} />;
}

function TrustDialog({ repo }: { repo: Repository }) {
  const { t } = useTranslation("shell");
  const [isSaving, setSaving] = useState(false);
  const refuse = () => useWorkspace.getState().closeTab(repo.id);
  const accept = async () => {
    setSaving(true);
    try {
      // The dialog goes away when the list says so.
      await trustRepository(repo.id);
    } catch (error) {
      reportError(error, repo.id);
    }
    setSaving(false);
  };
  const { data, error } = useQuery({
    queryKey: appKey("programs", repo.id),
    queryFn: () => getPrograms(repo.id),
    // The folder may have changed since the last time.
    staleTime: 0,
    gcTime: 0,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && refuse()}
      role="alertdialog"
      title={t("trust.title", { name: repo.name })}
      description={t("trust.help")}
      footer={
        <>
          <Button onClick={refuse}>{t("trust.refuse")}</Button>
          <Button variant="primary" disabled={isSaving || (!data && !error)} onClick={() => void accept()}>
            {t("trust.accept")}
          </Button>
        </>
      }
    >
      <code className="block select-text break-all rounded-control bg-sunken p-3 text-sm">{repo.path}</code>
      <p className="mt-2 text-muted text-sm">{t("trust.nothingRuns")}</p>
      {!data && !error && <p className="mt-4 text-muted">{t("trust.reading")}</p>}
      {error && <p className="mt-4 text-removed">{describeError(normalizeError(error)).title}</p>}
      {data && (
        <div className="mt-4 flex flex-col gap-3">
          <Programs title={t("trust.hooks")} count={data.hooks.length}>
            {data.hooks.map(({ name, submodule }) => (
              <Program key={`${submodule}/${name}`} name={name} submodule={submodule} />
            ))}
          </Programs>
          <Programs title={t("trust.settings")} count={data.settings.length}>
            {data.settings.map(({ key, value, submodule }, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a setting can be there twice, and the list is fixed
              <Program key={i} name={key} value={value} submodule={submodule} />
            ))}
          </Programs>
          {data.hooks.length + data.settings.length === 0 && <p>{t("trust.none")}</p>}
          {data.includesFiles && <p>{t("trust.includes")}</p>}
          {data.isIncomplete && <p>{t("trust.incomplete")}</p>}
          <p className="text-muted text-sm">{t("trust.limits")}</p>
        </div>
      )}
    </Dialog>
  );
}

function Programs({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <section className="rounded-control border border-line">
      <h3 className="px-3.5 pt-2.5 pb-1 font-semibold text-sm">{title}</h3>
      <ul className="max-h-40 overflow-auto px-3.5 pb-2.5">{children}</ul>
    </section>
  );
}

function Program({ name, value, submodule }: { name: string; value?: string; submodule: string | null }) {
  const { t } = useTranslation("shell");
  return (
    <li className="py-1">
      <code className="select-text break-all">{name}</code>
      {submodule !== null && (
        <span className="ml-2 text-muted text-sm">{t("trust.inSubmodule", { path: submodule })}</span>
      )}
      {value !== undefined && <code className="block select-text break-all text-muted text-sm">{value}</code>}
    </li>
  );
}
