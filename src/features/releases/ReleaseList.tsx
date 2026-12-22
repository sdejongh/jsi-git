import { PackageCheck, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Page } from "@/bindings/forge/Page";
import type { Release } from "@/bindings/forge/Release";
import { Badge, Button, EmptyState, PanelHeader, SkeletonRows, VirtualList } from "@/components";
import {
  browse,
  ForgeProblem,
  type Hosted,
  HostedPicker,
  RefreshButton,
  StaleNotice,
  When,
  WithHosting,
} from "@/components/forge";
import type { ViewProps } from "@/extensions";
import { listReleases, usePlacePages } from "@/ipc/forge";
import { useDensity } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { openCreate } from "./actions";

/** A draft has no tag yet on some platforms, and two drafts may be for the same one. */
export const keyOf = ({ tagName, createdAt }: Release) => `${tagName}\n${createdAt}`;

export const useReleases = (hosted: Hosted | null) =>
  usePlacePages<Release>(
    hosted,
    ["releases"],
    (place, cursor): Promise<Page<Release>> => listReleases(place, cursor),
  );

export default function ReleaseList(props: ViewProps) {
  const { t } = useTranslation("releases");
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
  const { t } = useTranslation("releases");
  const { row } = useDensity();
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const query = useReleases(hosted);
  const items = query.data?.pages.flatMap((page) => page.items);
  const retry = () => void query.refetch();
  return (
    <>
      <PanelHeader
        title={t("title")}
        actions={
          <>
            <RefreshButton busy={query.isFetching} onClick={retry} />
            <Button size="sm" icon={Plus} onClick={() => void openCreate(repoId)}>
              {t("create.open")}
            </Button>
          </>
        }
      />
      <div className="shrink-0 px-pad py-2 compact:px-1.5 compact:py-1.5">
        <HostedPicker hosted={hosted} choices={choices} onChoose={() => setSelected([])} />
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
            getKey={keyOf}
            getText={(release) => release.name}
            label={t("title")}
            rowHeight={Math.max(row + 12, 42)}
            selectedKeys={selected}
            onSelectionChange={(keys) => setSelected(keys)}
            onEndReached={() => query.hasNextPage && !query.isFetching && void query.fetchNextPage()}
            contextMenu={([release]) =>
              release?.webUrl
                ? [
                    {
                      id: "browse",
                      label: t("forge:openInBrowser"),
                      onSelect: () => void browse(release.webUrl as string),
                    },
                  ]
                : []
            }
            empty={
              <EmptyState
                icon={PackageCheck}
                title={t("empty")}
                guidance={t("emptyHelp")}
                actions={
                  <Button icon={Plus} onClick={() => void openCreate(repoId)}>
                    {t("create.title")}
                  </Button>
                }
              />
            }
            renderRow={(release) => (
              <>
                <PackageCheck className="size-icon shrink-0 text-subtle" aria-hidden />
                <span className="ml-2.5 min-w-0 flex-1 leading-snug">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-medium">{release.name || release.tagName}</span>
                    <Marks release={release} />
                  </span>
                  <span className="flex gap-1.5 text-muted text-sm">
                    <code className="truncate">{release.tagName}</code>
                    <When date={release.publishedAt ?? release.createdAt} />
                  </span>
                </span>
              </>
            )}
          />
        </>
      )}
    </>
  );
}

export function Marks({ release: { draft, prerelease } }: { release: Release }) {
  const { t } = useTranslation("releases");
  return (
    <>
      {draft && <Badge>{t("draft")}</Badge>}
      {prerelease && <Badge tone="modified">{t("prerelease")}</Badge>}
    </>
  );
}
