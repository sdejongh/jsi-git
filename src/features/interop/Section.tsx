import { Unplug } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { InteropComponents } from "@/bindings/InteropComponents";
import { EmptyState, ErrorState, SkeletonRows } from "@/components";
import { useComponents } from "@/ipc/interop";
import type { RepoId } from "@/ipc/types";

export function Section({ title, help, children }: { title: string; help: string; children: ReactNode }) {
  return (
    <section className="rounded-panel border border-line bg-surface p-4 compact:p-2.5">
      <h3 className="font-semibold">{title}</h3>
      <p className="mb-4 max-w-[70ch] text-pretty text-muted text-sm compact:mb-2">{help}</p>
      {children}
    </section>
  );
}

/** Shows `children` when git has the command, or else says what to install. */
export function WhenInstalled({
  repoId,
  name,
  children,
}: {
  repoId: RepoId;
  name: keyof InteropComponents;
  children: ReactNode;
}) {
  const { t } = useTranslation("interop");
  const { data, error, refetch } = useComponents(repoId);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows count={3} />;
  if (data[name]) return children;
  return (
    <EmptyState
      icon={Unplug}
      title={t("missing.title", { command: `git ${name}` })}
      description={t(`missing.${name}`)}
      guidance={t("missing.guidance")}
    />
  );
}
