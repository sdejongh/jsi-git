import { CirclePlay } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState, PanelHeader, Select, Sha, SkeletonRows, VirtualList } from "@/components";
import {
  browse,
  CiIcon,
  ForgeProblem,
  type Hosted,
  HostedPicker,
  RefreshButton,
  StaleNotice,
  When,
  WithHosting,
} from "@/components/forge";
import type { ViewProps } from "@/extensions";
import { useBranches } from "@/ipc/branch";
import { listRuns, usePlacePages } from "@/ipc/forge";
import { useDensity } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";

const all = "*";

export default function RunList(props: ViewProps) {
  const { t } = useTranslation("ci");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WithHosting repoId={props.repoId} what={t("what")}>
        {(hosted, choices) => (
          <Listed key={hosted.accountId + hosted.remote} {...props} hosted={hosted} choices={choices} />
        )}
      </WithHosting>
    </div>
  );
}

function Listed({ repoId, viewId, hosted, choices }: ViewProps & { hosted: Hosted; choices: Hosted[] }) {
  const { t } = useTranslation("ci");
  const { row } = useDensity();
  const branches = useBranches(repoId).data ?? [];
  const [branch, setBranch] = useState(all);
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const query = usePlacePages(hosted, ["ci", "runs", branch], (place, cursor) =>
    listRuns(place, { branch: branch === all ? null : branch, sha: null, cursor, perPage: null }),
  );
  const items = query.data?.pages.flatMap((page) => page.items);
  const retry = () => void query.refetch();
  const names = [
    ...new Set(branches.filter(({ remote }) => remote === hosted.remote).map((it) => it.shortName)),
  ];
  return (
    <>
      <PanelHeader title={t("title")} actions={<RefreshButton busy={query.isFetching} onClick={retry} />} />
      <div className="flex shrink-0 flex-col gap-1.5 px-pad py-2 compact:px-1.5 compact:py-1.5">
        <HostedPicker hosted={hosted} choices={choices} onChoose={() => setSelected([])} />
        <Select<string>
          label={t("branch")}
          value={branch}
          onValueChange={setBranch}
          options={[
            { value: all, label: t("allBranches") },
            ...names.map((name) => ({ value: name, label: name })),
          ]}
        />
      </div>
      {!items ? (
        query.error ? (
          <ForgeProblem error={query.error} account={hosted.account} onRetry={retry} />
        ) : (
          <SkeletonRows />
        )
      ) : (
        <>
          <StaleNotice error={query.error} updatedAt={query.dataUpdatedAt} onRetry={retry} />
          <VirtualList
            items={items}
            getKey={(run) => String(run.id)}
            getText={(run) => run.name}
            getLabel={(run) => `${t(`forge:ci.${run.state}`)}, ${run.name}, ${run.branch ?? ""}`}
            label={t("title")}
            rowHeight={Math.max(row + 12, 42)}
            selectedKeys={selected}
            onSelectionChange={(keys) => setSelected(keys)}
            onEndReached={() => query.hasNextPage && !query.isFetching && void query.fetchNextPage()}
            contextMenu={([run]) =>
              run?.webUrl
                ? [
                    {
                      id: "browse",
                      label: t("forge:openInBrowser"),
                      onSelect: () => void browse(run.webUrl as string),
                    },
                  ]
                : []
            }
            empty={<EmptyState icon={CirclePlay} title={t("empty")} guidance={t("emptyHelp")} />}
            renderRow={(run) => (
              <>
                <CiIcon state={run.state} />
                <span className="ml-2.5 min-w-0 flex-1 leading-snug">
                  <span className="block truncate font-medium" title={run.name}>
                    {run.name}
                  </span>
                  <span className="flex gap-1.5 text-muted text-sm">
                    {run.branch && <span className="truncate">{run.branch}</span>}
                    <When date={run.createdAt} />
                  </span>
                </span>
                <Sha value={run.sha} className="ml-2 text-xs" />
              </>
            )}
          />
        </>
      )}
    </>
  );
}
