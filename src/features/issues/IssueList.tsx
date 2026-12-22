import {
  CircleCheck,
  CircleDot,
  GitBranchPlus,
  MessageSquare,
  Plus,
  SlidersHorizontal,
  Tag,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueState } from "@/bindings/forge/IssueState";
import type { IssueStateFilter } from "@/bindings/forge/IssueStateFilter";
import {
  Button,
  cn,
  EmptyState,
  IconButton,
  Menu,
  PanelHeader,
  SearchInput,
  Select,
  SkeletonRows,
  VirtualList,
} from "@/components";
import {
  browse,
  ForgeProblem,
  type Hosted,
  HostedPicker,
  LabelChip,
  LabelPicker,
  RefreshButton,
  StaleNotice,
  useSettled,
  When,
  WithHosting,
} from "@/components/forge";
import type { ViewProps } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { listIssues, usePlacePages } from "@/ipc/forge";
import { useDensity } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { openBranch, openCreate } from "./actions";

export function IssueIcon({ state, className }: { state: IssueState; className?: string }) {
  const { t } = useTranslation("issues");
  const Icon = state === "open" ? CircleDot : CircleCheck;
  return (
    <span
      role="img"
      aria-label={t(`state.${state}`)}
      title={t(`state.${state}`)}
      className="inline-flex shrink-0 align-[-0.2em]"
    >
      <Icon
        className={cn("size-icon", state === "open" ? "text-added" : "text-renamed", className)}
        aria-hidden
      />
    </span>
  );
}

const states: IssueStateFilter[] = ["open", "closed", "all"];

export default function IssueList(props: ViewProps) {
  const { t } = useTranslation("issues");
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

function Listed({
  repoId,
  viewId,
  params,
  hosted,
  choices,
}: ViewProps & { hosted: Hosted; choices: Hosted[] }) {
  const { t } = useTranslation("issues");
  const { account } = hosted;
  const { row } = useDensity();
  const [state, setState] = useState<IssueStateFilter>("open");
  const [text, setText] = useState("");
  const [labels, setLabels] = useState<string[]>([]);
  const [who, setWho] = useState<"assignee" | "author" | null>(null);
  const search = useSettled(text.trim());
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const filter = {
    state,
    search: search || null,
    labels,
    assignee: who === "assignee" ? account.login : null,
    author: who === "author" ? account.login : null,
    perPage: null,
  };
  const query = usePlacePages(hosted, ["issues", "list", filter], (place, cursor) =>
    listIssues(place, { ...filter, cursor }),
  );
  useEffect(() => {
    if (typeof params.number === "number") setSelected([String(params.number)]);
  }, [params, setSelected]);
  const items = query.data?.pages.flatMap((page) => page.items);
  const isFiltered = search !== "" || labels.length > 0 || who !== null;
  const retry = () => void query.refetch();
  const create = async () => {
    const number = await openCreate(repoId);
    if (number) setSelected([String(number)]);
  };
  return (
    <>
      <PanelHeader
        title={t("nav:issues.title")}
        actions={
          <>
            <RefreshButton busy={query.isFetching} onClick={retry} />
            <Button size="sm" icon={Plus} onClick={() => void create()}>
              {t("create.open")}
            </Button>
          </>
        }
      />
      <div className="flex shrink-0 flex-col gap-1.5 px-pad py-2 compact:px-1.5 compact:py-1.5">
        <HostedPicker hosted={hosted} choices={choices} onChoose={() => setSelected([])} />
        <div className="flex items-center gap-1.5">
          <SearchInput value={text} onValueChange={setText} label={t("search")} className="min-w-0 flex-1" />
          <Select<IssueStateFilter>
            label={t("filter.state")}
            value={state}
            onValueChange={setState}
            className="shrink-0"
            options={states.map((value) => ({ value, label: t(`filter.${value}`) }))}
          />
          <LabelPicker
            hosted={hosted}
            chosen={labels}
            onChange={setLabels}
            trigger={
              <IconButton
                icon={Tag}
                label={t("filter.labels")}
                aria-pressed={labels.length > 0}
                className={cn(labels.length > 0 && "text-accent-text")}
              />
            }
          />
          <Menu
            align="end"
            trigger={
              <IconButton
                icon={SlidersHorizontal}
                label={t("filter.more")}
                className={cn(who && "text-accent-text")}
              />
            }
            entries={[
              ...(["assignee", "author"] as const).map((value) => ({
                id: value,
                label: t(`filter.${value}`),
                checked: who === value,
                onSelect: () => setWho(who === value ? null : value),
              })),
              { type: "separator", id: "after" },
              {
                id: "reset",
                label: t("filter.reset"),
                disabled: !isFiltered,
                onSelect: () => {
                  setWho(null);
                  setLabels([]);
                  setText("");
                },
              },
            ]}
          />
        </div>
      </div>
      {!items ? (
        query.error ? (
          <ForgeProblem error={query.error} account={account} onRetry={retry} />
        ) : (
          <SkeletonRows />
        )
      ) : (
        <>
          <StaleNotice error={query.error} updatedAt={query.dataUpdatedAt} onRetry={retry} />
          <VirtualList
            items={items}
            getKey={(issue) => String(issue.number)}
            getText={(issue) => issue.title}
            getLabel={(issue) =>
              `${t(`state.${issue.state}`)}, #${issue.number}, ${issue.title}, ${issue.author?.login ?? ""}`
            }
            label={t("nav:issues.title")}
            rowHeight={Math.max(row + 12, 42)}
            selectedKeys={selected}
            onSelectionChange={(keys) => setSelected(keys)}
            onEndReached={() => query.hasNextPage && !query.isFetching && void query.fetchNextPage()}
            contextMenu={([issue]) =>
              issue
                ? [
                    {
                      id: "branch",
                      label: t("branch.action"),
                      icon: GitBranchPlus,
                      onSelect: () => void openBranch(hosted, issue),
                    },
                    { type: "separator", id: "after" },
                    {
                      id: "browse",
                      label: t("forge:openInBrowser"),
                      onSelect: () => void browse(issue.webUrl),
                    },
                    { id: "copy", label: t("forge:copyLink"), onSelect: () => void copyText(issue.webUrl) },
                  ]
                : []
            }
            empty={
              isFiltered || state !== "open" ? (
                <EmptyState icon={CircleDot} title={t("none")} />
              ) : (
                <EmptyState
                  icon={CircleDot}
                  title={t("empty")}
                  guidance={t("emptyHelp")}
                  actions={
                    <Button icon={Plus} onClick={() => void create()}>
                      {t("create.title")}
                    </Button>
                  }
                />
              )
            }
            renderRow={(issue) => (
              <>
                <IssueIcon state={issue.state} />
                <span className="ml-2.5 min-w-0 flex-1 leading-snug">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium" title={issue.title}>
                      {issue.title}
                    </span>
                    {issue.labels.slice(0, 2).map((label) => (
                      <LabelChip key={label.name} label={label} className="max-w-24" />
                    ))}
                  </span>
                  <span className="flex items-center gap-1.5 text-muted text-sm">
                    <span className="tabular">#{issue.number}</span>
                    {issue.author && <span className="truncate">{issue.author.login}</span>}
                    <When date={issue.updatedAt ?? issue.createdAt} />
                  </span>
                </span>
                {issue.commentCount > 0 && (
                  <span className="tabular ml-2 inline-flex shrink-0 items-center gap-1 text-sm text-subtle">
                    <MessageSquare className="size-3.5" aria-hidden />
                    {issue.commentCount}
                  </span>
                )}
              </>
            )}
          />
        </>
      )}
    </>
  );
}
