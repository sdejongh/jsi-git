import { FolderCog } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Badge,
  EmptyState,
  ErrorState,
  IconButton,
  openDialog,
  PanelHeader,
  Segmented,
  SkeletonRows,
  VirtualList,
} from "@/components";
import type { ViewProps } from "@/extensions";
import { useHooks } from "@/ipc/hooks";
import { useViewPreference } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { arrange, groupOf } from "./model";
import { PathDialog } from "./PathDialog";

export default function HookList({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("hooks");
  const { data, error, refetch } = useHooks(repoId);
  const [selected, select] = useViewSelection(repoId, viewId);
  const [shown, setShown] = useViewPreference<"usual" | "all">("hooks.shown", "usual");
  const hooks = useMemo(() => arrange(data?.hooks ?? [], shown), [data, shown]);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows />;
  return (
    <>
      <PanelHeader
        title={t("title")}
        actions={
          <>
            <Segmented<"usual" | "all">
              label={t("shown.label")}
              value={shown}
              onValueChange={setShown}
              options={[
                { value: "usual", label: t("shown.usual") },
                { value: "all", label: t("shown.all") },
              ]}
            />
            <IconButton
              size="sm"
              icon={FolderCog}
              label={t("path.open")}
              onClick={() => void openDialog(<PathDialog repoId={repoId} hooks={data} />)}
            />
          </>
        }
      />
      {data.configuredPath !== null && (
        <p className="shrink-0 border-line border-b bg-sunken px-pad py-2 text-sm compact:py-1">
          {t("path.other")} <code className="select-text break-all">{data.configuredPath}</code>
        </p>
      )}
      <VirtualList
        className="min-h-0 flex-1"
        label={t("list")}
        items={hooks}
        getKey={({ name }) => name}
        getText={({ name }) => name}
        getLabel={({ name, state }) => [label(name), name, t(`state.${state}`)].join(", ")}
        rowHeight={48}
        selectedKeys={selected}
        onSelectionChange={select}
        empty={<EmptyState title={t("none")} />}
        renderRow={({ name, state }) => (
          <>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate">{label(name)}</span>
              <span className="block truncate font-mono text-sm text-subtle">{name}</span>
            </span>
            {(state === "active" || state === "disabled") && (
              <Badge tone={state === "active" ? "added" : "neutral"}>{t(`state.${state}`)}</Badge>
            )}
          </>
        )}
      />
    </>
  );

  function label(name: string): string {
    return groupOf(name) ? t(`hook.${name}.label`) : t("unknown");
  }
}
