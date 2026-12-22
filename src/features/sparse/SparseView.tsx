import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, SkeletonRows, Tabs } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRepository } from "@/ipc/repo";
import { useSparseFolders, useSparseState } from "@/ipc/sparse";
import { ChooseTab } from "./ChooseTab";
import { MissingTab } from "./MissingTab";

/** A part of the files, or of the history. A bare repository has no files to choose. */
export default function SparseView(props: ViewProps) {
  const repo = useRepository(props.repoId);
  return repo?.bare ? <MissingTab repoId={props.repoId} /> : <Choice {...props} />;
}

function Choice({ repoId, params }: ViewProps) {
  const { t } = useTranslation("sparse");
  const asked = params.tab === "missing" ? "missing" : "choose";
  const [tab, setTab] = useState<string>(asked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when navigate() asks for a tab
  useEffect(() => setTab(asked), [params]);
  const state = useSparseState(repoId);
  const folders = useSparseFolders(repoId, true);
  const error = state.error ?? folders.error;
  if (error) {
    return (
      <ErrorState
        error={error}
        onRetry={() => {
          void state.refetch();
          void folders.refetch();
        }}
      />
    );
  }
  if (!state.data || !folders.data) return <SkeletonRows />;
  return (
    <Tabs
      label={t("tabs.label")}
      value={tab}
      onValueChange={setTab}
      className="min-h-0 flex-1 bg-surface"
      items={[
        {
          value: "choose",
          label: t("tabs.choose"),
          content: (
            <ChooseTab
              // What was being chosen no longer starts from the same place.
              key={`${repoId}:${JSON.stringify(state.data)}`}
              repoId={repoId}
              state={state.data}
              folders={folders.data}
            />
          ),
        },
        { value: "missing", label: t("tabs.missing"), content: <MissingTab key={repoId} repoId={repoId} /> },
      ]}
    />
  );
}
