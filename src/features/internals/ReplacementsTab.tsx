import { ArrowRight, GitFork, Repeat2, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge, Button, EmptyState, ErrorState, IconButton, openDialog, SkeletonRows } from "@/components";
import { useReplacements } from "@/ipc/replace";
import type { RepoId } from "@/ipc/types";
import { convertGraftFile, inspect, removeReplacement } from "./actions";
import { GraftDialog, ReplaceDialog } from "./ReplaceDialogs";

/** Objects that git reads in place of others, without rewriting the history. */
export function ReplacementsTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("internals");
  const { data, error, refetch } = useReplacements(repoId);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows count={3} />;
  const actions = (
    <>
      <Button size="sm" icon={GitFork} onClick={() => void openDialog(<GraftDialog repoId={repoId} />)}>
        {t("graft.open")}
      </Button>
      <Button size="sm" icon={Repeat2} onClick={() => void openDialog(<ReplaceDialog repoId={repoId} />)}>
        {t("replace.open")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        title={t("replace.convertHelp")}
        onClick={() => void convertGraftFile(repoId)}
      >
        {t("replace.convert")}
      </Button>
    </>
  );
  if (data.length === 0) {
    return (
      <EmptyState
        icon={Repeat2}
        title={t("replace.none")}
        description={t("replace.purpose")}
        guidance={t("replace.guidance")}
        actions={actions}
      />
    );
  }
  return (
    <div className="mx-auto w-full max-w-[900px] p-pad">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 basis-64 text-pretty text-muted text-sm">{t("replace.local")}</p>
        {actions}
      </div>
      <ul className="flex flex-col gap-2">
        {data.map(({ original, replacement, kind }) => (
          <li
            key={original}
            className="flex flex-wrap items-center gap-3 rounded-control border border-line bg-surface px-3.5 py-2 compact:py-1"
          >
            <Badge>{t(`kind.${kind}`, { defaultValue: kind })}</Badge>
            <span className="flex min-w-0 flex-1 items-center gap-2.5">
              <Oid repoId={repoId} oid={original} label={t("replace.original")} />
              <ArrowRight className="size-4 shrink-0 text-subtle" aria-label={t("replace.by")} />
              <Oid repoId={repoId} oid={replacement} label={t("replace.new")} />
            </span>
            <IconButton
              size="sm"
              icon={Trash2}
              label={t("replace.removeNamed", { oid: original.slice(0, 8) })}
              onClick={() => void removeReplacement(repoId, original)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Oid({ repoId, oid, label }: { repoId: RepoId; oid: string; label: string }) {
  return (
    <button
      type="button"
      title={oid}
      aria-label={`${label} ${oid.slice(0, 8)}`}
      onClick={() => inspect(repoId, oid)}
      className="font-mono text-accent-text underline-offset-2 hover:underline"
    >
      {oid.slice(0, 12)}
    </button>
  );
}
