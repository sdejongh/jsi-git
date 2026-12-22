import { History, Lock, Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge, Button, EmptyState, ErrorState, Explain, IconButton, SkeletonRows } from "@/components";
import { useLfsPatterns } from "@/ipc/lfs";
import type { RepoId } from "@/ipc/types";
import { openTrack, untrack } from "./actions";
import { canUntrack, showPattern } from "./model";

export function PatternsTab({ repoId, onMigrate }: { repoId: RepoId; onMigrate: () => void }) {
  const { t } = useTranslation("lfs");
  const { data: patterns, error, refetch } = useLfsPatterns(repoId);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!patterns) return <SkeletonRows />;
  if (patterns.length === 0) {
    return (
      <EmptyState
        icon={Plus}
        title={t("patterns.empty")}
        guidance={t("patterns.emptyHelp")}
        actions={
          <Button variant="primary" icon={Plus} onClick={() => void openTrack(repoId)}>
            {t("track.open")}
          </Button>
        }
      />
    );
  }
  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-4 p-pad">
      <Explain>{t("patterns.tip")}</Explain>
      <ul className="divide-y divide-line rounded-control border border-line">
        {patterns.map((pattern) => {
          const name = showPattern(pattern.pattern);
          return (
            <li
              key={`${pattern.source}:${pattern.pattern}:${pattern.isExcluded}`}
              className="flex min-h-row items-center gap-3 px-3 py-1.5"
            >
              <code className="min-w-0 flex-1 select-text break-all">{name}</code>
              {pattern.isExcluded && <Badge>{t("patterns.excluded")}</Badge>}
              {pattern.isLockable && <Badge icon={Lock}>{t("patterns.lockable")}</Badge>}
              {pattern.source !== ".gitattributes" && (
                <span className="truncate text-muted text-sm">
                  {t("patterns.from", { path: pattern.source })}
                </span>
              )}
              {canUntrack(pattern) && (
                <IconButton
                  icon={X}
                  size="sm"
                  label={t("untrack.open", { pattern: name })}
                  onClick={() => void untrack(repoId, pattern.pattern, pattern.isLockable)}
                />
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button icon={Plus} onClick={() => void openTrack(repoId)}>
          {t("track.open")}
        </Button>
        <Button icon={History} onClick={onMigrate}>
          {t("patterns.migrate")}
        </Button>
      </div>
    </div>
  );
}
