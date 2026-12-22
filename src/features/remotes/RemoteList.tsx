import { Cloud, Plus } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button, EmptyState, ErrorState, PanelHeader, SkeletonRows, VirtualList } from "@/components";
import { targetMenuEntries, type ViewProps } from "@/extensions";
import { usePruneSelection } from "@/extensions/selection";
import { useBranches } from "@/ipc/branch";
import { useRemotes } from "@/ipc/remote";
import type { Remote } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { openAdd, openEdit, remove } from "./actions";
import { maskUrl } from "./model";

const keyOf = (remote: Remote) => remote.name;

export default function RemoteList({ repoId, viewId, params }: ViewProps) {
  const { t } = useTranslation("remotes");
  const { data: remotes, error, refetch } = useRemotes(repoId);
  const branches = useBranches(repoId).data;
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const [first] = remotes ?? [];
  useEffect(() => {
    if (typeof params.name === "string") setSelected([params.name]);
  }, [params, setSelected]);
  // Most repositories have one remote: showing it at once saves a click.
  useEffect(() => {
    if (first && remotes?.length === 1 && selected.length === 0) setSelected([first.name]);
  }, [first, remotes, selected, setSelected]);
  usePruneSelection(
    useMemo(() => remotes?.map(keyOf), [remotes]),
    selected,
    setSelected,
  );
  const create = (
    <Button size="sm" icon={Plus} onClick={() => void openAdd(repoId)}>
      {t("add.open")}
    </Button>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader title={t("title")} actions={create} />
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !remotes ? (
        <SkeletonRows />
      ) : (
        <VirtualList
          items={remotes}
          getKey={keyOf}
          getText={keyOf}
          label={t("title")}
          selectedKeys={selected}
          onSelectionChange={(keys) => setSelected(keys)}
          onActivate={(remote) => void openEdit(repoId, remote)}
          onDelete={([remote]) => remote && void remove(repoId, remote)}
          contextMenu={([remote]) => (remote ? targetMenuEntries("remote", { repoId, remote }) : [])}
          empty={<EmptyState icon={Cloud} title={t("empty")} guidance={t("emptyHelp")} />}
          renderRow={(remote) => (
            <>
              <Cloud className="size-icon shrink-0 text-subtle" aria-hidden />
              <span className="ml-2.5 shrink-0 font-medium">{remote.name}</span>
              <span
                className="ml-3 min-w-0 flex-1 truncate font-mono text-muted text-sm"
                title={maskUrl(remote.urls[0] ?? "")}
              >
                {maskUrl(remote.urls[0] ?? "")}
              </span>
              <span className="tabular ml-3 shrink-0 text-sm text-subtle">
                {t("branches", {
                  count: branches?.filter((branch) => branch.remote === remote.name).length ?? 0,
                })}
              </span>
            </>
          )}
        />
      )}
    </div>
  );
}
