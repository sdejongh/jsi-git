import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestCreateArrow,
  GitPullRequestDraft,
  Plus,
  SlidersHorizontal,
  Tag,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PullRequest } from "@/bindings/forge/PullRequest";
import type { PullRequestStateFilter } from "@/bindings/forge/PullRequestStateFilter";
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
  numberOf,
  RefreshButton,
  StaleNotice,
  useSettled,
  useWords,
  When,
  WithHosting,
} from "@/components/forge";
import type { ViewProps } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { listPulls, usePlacePages } from "@/ipc/forge";
import { useDensity } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { checkOut, openCreate } from "./actions";

export function PullIcon({ pull, className }: { pull: PullRequest; className?: string }) {
  const { t } = useTranslation("pulls");
  const { state, draft } = pull;
  const kind = state === "open" && draft ? "draft" : state;
  const [Icon, colour] = {
    open: [GitPullRequest, "text-added"] as const,
    draft: [GitPullRequestDraft, "text-muted"] as const,
    merged: [GitMerge, "text-renamed"] as const,
    closed: [GitPullRequestClosed, "text-removed"] as const,
  }[kind];
  return (
    <span
      role="img"
      aria-label={t(`state.${kind}`)}
      title={t(`state.${kind}`)}
      className="inline-flex shrink-0 align-[-0.2em]"
    >
      <Icon className={cn("size-icon", colour, className)} aria-hidden />
    </span>
  );
}

const states: PullRequestStateFilter[] = ["open", "merged", "closed", "all"];

export default function PullList(props: ViewProps) {
  const { t } = useTranslation("pulls");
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
  const { t } = useTranslation("pulls");
  const { account } = hosted;
  const words = useWords(account.platform);
  const { row } = useDensity();
  const [state, setState] = useState<PullRequestStateFilter>("open");
  const [text, setText] = useState("");
  const [labels, setLabels] = useState<string[]>([]);
  const [mine, setMine] = useState(false);
  const search = useSettled(text.trim());
  const [selected, setSelected] = useViewSelection(repoId, viewId);
  const filter = {
    state,
    search: search || null,
    labels,
    author: mine ? account.login : null,
    targetBranch: null,
    perPage: null,
  };
  const query = usePlacePages(hosted, ["pulls", "list", filter], (place, cursor) =>
    listPulls(place, { ...filter, cursor }),
  );
  useEffect(() => {
    if (typeof params.number === "number") setSelected([String(params.number)]);
  }, [params, setSelected]);
  const items = query.data?.pages.flatMap((page) => page.items);
  const isFiltered = search !== "" || labels.length > 0 || mine;
  const retry = () => void query.refetch();
  const create = async () => {
    const number = await openCreate(repoId);
    if (number) setSelected([String(number)]);
  };
  return (
    <>
      <PanelHeader
        title={words.Requests}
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
          <SearchInput
            value={text}
            onValueChange={setText}
            label={t("search", words)}
            className="min-w-0 flex-1"
          />
          <Select<PullRequestStateFilter>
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
                className={cn(mine && "text-accent-text")}
              />
            }
            entries={[
              { id: "mine", label: t("filter.mine"), checked: mine, onSelect: () => setMine(!mine) },
              {
                id: "reset",
                label: t("filter.reset"),
                disabled: !isFiltered,
                onSelect: () => {
                  setMine(false);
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
            getKey={(pull) => String(pull.number)}
            getText={(pull) => pull.title}
            getLabel={(pull) =>
              `${t(`state.${pull.state}`)}, ${numberOf(account.platform, pull.number)}, ${pull.title}, ${pull.author?.login ?? ""}`
            }
            label={words.Requests}
            rowHeight={Math.max(row + 12, 42)}
            selectedKeys={selected}
            onSelectionChange={(keys) => setSelected(keys)}
            onEndReached={() => query.hasNextPage && !query.isFetching && void query.fetchNextPage()}
            contextMenu={([pull]) =>
              pull
                ? [
                    {
                      id: "checkout",
                      label: t("checkout.action"),
                      icon: GitPullRequestCreateArrow,
                      onSelect: () => void checkOut(hosted, pull),
                    },
                    { type: "separator", id: "after" },
                    {
                      id: "browse",
                      label: t("forge:openInBrowser"),
                      onSelect: () => void browse(pull.webUrl),
                    },
                    { id: "copy", label: t("forge:copyLink"), onSelect: () => void copyText(pull.webUrl) },
                  ]
                : []
            }
            empty={
              isFiltered || state !== "open" ? (
                <EmptyState icon={GitPullRequest} title={t("none", words)} />
              ) : (
                <EmptyState
                  icon={GitPullRequest}
                  title={t("empty", words)}
                  guidance={t("emptyHelp", words)}
                  actions={
                    <Button icon={Plus} onClick={() => void create()}>
                      {t("create.title", words)}
                    </Button>
                  }
                />
              )
            }
            renderRow={(pull) => (
              <>
                <PullIcon pull={pull} />
                <span className="ml-2.5 min-w-0 flex-1 leading-snug">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium" title={pull.title}>
                      {pull.title}
                    </span>
                    {pull.labels.slice(0, 2).map((label) => (
                      <LabelChip key={label.name} label={label} className="max-w-24" />
                    ))}
                  </span>
                  <span className="flex gap-1.5 truncate text-muted text-sm">
                    <span className="tabular">{numberOf(account.platform, pull.number)}</span>
                    {pull.author && <span className="truncate">{pull.author.login}</span>}
                    <When date={pull.updatedAt ?? pull.createdAt} />
                    {pull.draft && <span>· {t("state.draft")}</span>}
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
