import { Lock, MoreHorizontal, RotateCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, EmptyState, ErrorState, IconButton, Menu, RelativeTime, SkeletonRows } from "@/components";
import { useLfsLocks } from "@/ipc/lfs";
import type { RepoId } from "@/ipc/types";
import { unlock } from "./actions";

/** Who is working on a file that cannot be merged. The server knows, so it is asked only on demand. */
export function LocksTab({ repoId, remote }: { repoId: RepoId; remote: string | null }) {
  const { t } = useTranslation("lfs");
  const [asked, setAsked] = useState(false);
  const { data: locks, error, refetch, isFetching } = useLfsLocks(repoId, remote, asked);
  if (!locks && !error && !isFetching) {
    return (
      <EmptyState
        icon={Lock}
        title={t("locks.title")}
        description={t("locks.help")}
        actions={
          <Button variant="primary" onClick={() => setAsked(true)}>
            {t("locks.ask")}
          </Button>
        }
      />
    );
  }
  if (isFetching) return <SkeletonRows count={4} />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!locks) return null;
  const again = (
    <Button size="sm" icon={RotateCw} onClick={() => void refetch()}>
      {t("locks.again")}
    </Button>
  );
  if (locks.length === 0) {
    return <EmptyState icon={Lock} title={t("locks.none")} guidance={t("locks.noneHelp")} actions={again} />;
  }
  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-3 p-pad">
      <div className="flex justify-end">{again}</div>
      <ul className="divide-y divide-line rounded-control border border-line">
        {locks.map((lock) => (
          <li key={lock.id} className="flex min-h-row items-center gap-3 px-3 py-1.5">
            <Lock className="size-icon shrink-0 text-subtle" aria-hidden />
            <span className="min-w-0 flex-1">
              <code className="block select-text break-all">{lock.path}</code>
              <span className="text-muted text-sm">
                {lock.owner ?? t("locks.unknownOwner")}
                {!Number.isNaN(Date.parse(lock.lockedAt)) && (
                  <>
                    {", "}
                    <RelativeTime value={Date.parse(lock.lockedAt)} />
                  </>
                )}
              </span>
            </span>
            <Button size="sm" onClick={() => void unlock(repoId, lock, remote, false)}>
              {t("locks.unlock")}
            </Button>
            <Menu
              align="end"
              trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
              entries={[
                {
                  id: "force",
                  label: t("locks.force"),
                  danger: true,
                  onSelect: () => void unlock(repoId, lock, remote, true),
                },
              ]}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
