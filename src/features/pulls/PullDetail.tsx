import {
  CircleSlash,
  Download,
  ExternalLink,
  GitMerge,
  Link2,
  MessageSquareCheck,
  MoreHorizontal,
  RotateCcw,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PullRequest } from "@/bindings/forge/PullRequest";
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Menu,
  openDialog,
  PanelHeader,
  SkeletonRows,
  Tabs,
} from "@/components";
import {
  browse,
  Checks,
  CiIcon,
  ForgeProblem,
  type Hosted,
  numberOf,
  Person,
  RefreshButton,
  StaleNotice,
  useCommitStatus,
  useHosted,
  useWords,
  When,
} from "@/components/forge";
import type { ViewProps } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { getPull, refreshPlace, usePlace } from "@/ipc/forge";
import { useViewSelection } from "@/stores/workspace";
import { checkOut, setOpen } from "./actions";
import { Conversation } from "./Conversation";
import { MergeDialog } from "./MergeDialog";
import { PullCommits } from "./PullCommits";
import { PullFiles } from "./PullFiles";
import { PullIcon } from "./PullList";
import { ReviewDialog } from "./ReviewDialog";

export default function PullDetail({ repoId, viewId }: ViewProps) {
  const hosted = useHosted(repoId);
  const [[selected]] = useViewSelection(repoId, viewId);
  const number = Number(selected);
  if (!hosted || !number) return null;
  return <One key={`${hosted.remote}/${number}`} hosted={hosted} number={number} />;
}

function One({ hosted, number }: { hosted: Hosted; number: number }) {
  const { t } = useTranslation("pulls");
  const { account } = hosted;
  const words = useWords(account.platform);
  const query = usePlace(hosted, ["pulls", number, "detail"], (place) => getPull(place, number));
  const { data: pull, error, isFetching, dataUpdatedAt } = query;
  const status = useCommitStatus(hosted, pull?.headSha ?? null).data;
  const [tab, setTab] = useState("conversation");
  const [path, setPath] = useState<string>();
  const name = numberOf(account.platform, number);
  const refresh = () => {
    void refreshPlace(hosted, "pulls", number);
    void refreshPlace(hosted, "ci", "status");
  };
  if (!pull) {
    return (
      <>
        <PanelHeader title={`${words.Request} ${name}`} />
        {error ? (
          <ForgeProblem error={error} account={account} onRetry={() => void query.refetch()} />
        ) : (
          <SkeletonRows />
        )}
      </>
    );
  }
  return (
    <>
      <PanelHeader
        title={`${words.Request} ${name}`}
        actions={
          <>
            <RefreshButton busy={isFetching} onClick={refresh} />
            <More hosted={hosted} pull={pull} />
          </>
        }
      />
      <StaleNotice error={error} updatedAt={dataUpdatedAt} onRetry={refresh} />
      <Summary hosted={hosted} pull={pull} />
      <Tabs
        label={`${words.Request} ${name}`}
        value={tab}
        onValueChange={(next) => {
          setTab(next);
          setPath(undefined);
        }}
        items={[
          {
            value: "conversation",
            label: t("tab.conversation"),
            content: (
              <Conversation
                hosted={hosted}
                pull={pull}
                onShowFile={(file) => {
                  setPath(file);
                  setTab("files");
                }}
              />
            ),
          },
          {
            value: "commits",
            label: t("tab.commits"),
            content: <PullCommits hosted={hosted} number={number} />,
          },
          {
            value: "files",
            label: t("tab.files"),
            content: <PullFiles key={path} hosted={hosted} pull={pull} path={path} />,
          },
          {
            value: "checks",
            label: t("tab.checks"),
            icon: status?.state ? () => <CiIcon state={status.state ?? "unknown"} /> : undefined,
            content: pull.headSha ? (
              <Checks hosted={hosted} sha={pull.headSha} />
            ) : (
              <EmptyState title={t("forge:ci.none")} />
            ),
          },
        ]}
      />
    </>
  );
}

function Summary({ hosted, pull }: { hosted: Hosted; pull: PullRequest }) {
  const { t } = useTranslation("pulls");
  const { title, state, draft, author, sourceBranch, targetBranch, sourceRepo, fromFork, createdAt } = pull;
  const isOpen = state === "open";
  return (
    <section className="shrink-0 border-line border-b px-pad py-3 compact:py-2">
      <h3 className="select-text text-pretty break-words font-semibold text-lg">{title}</h3>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
        <Badge>
          <PullIcon pull={pull} className="mr-1 size-3.5" />
          {t(`state.${isOpen && draft ? "draft" : state}`)}
        </Badge>
        <Person user={author} />
        {sourceBranch && targetBranch && (
          <span className="min-w-0 break-words text-muted">
            <code className="text-fg">
              {fromFork && sourceRepo ? `${sourceRepo.owner}:` : ""}
              {sourceBranch}
            </code>{" "}
            → <code className="text-fg">{targetBranch}</code>
          </span>
        )}
        <When date={createdAt} className="text-muted" />
      </div>
      {isOpen && pull.mergeable === false && (
        <p className="mt-2 text-pretty text-conflict text-sm">{t("conflicting", { target: targetBranch })}</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2 compact:mt-2">
        {isOpen && (
          <Button
            size="sm"
            variant="primary"
            icon={GitMerge}
            onClick={() => void openDialog(<MergeDialog hosted={hosted} pull={pull} />)}
          >
            {t("merge.open")}
          </Button>
        )}
        {isOpen && (
          <Button
            size="sm"
            icon={MessageSquareCheck}
            onClick={() => void openDialog(<ReviewDialog hosted={hosted} pull={pull} />)}
          >
            {t("review.open")}
          </Button>
        )}
        <Button size="sm" icon={Download} onClick={() => void checkOut(hosted, pull)}>
          {t("checkout.action")}
        </Button>
      </div>
    </section>
  );
}

function More({ hosted, pull }: { hosted: Hosted; pull: PullRequest }) {
  const { t } = useTranslation("pulls");
  const { state, webUrl } = pull;
  return (
    <Menu
      align="end"
      trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("forge:more")} />}
      entries={[
        {
          id: "browse",
          label: t("forge:openInBrowser"),
          icon: ExternalLink,
          onSelect: () => void browse(webUrl),
        },
        { id: "copy", label: t("forge:copyLink"), icon: Link2, onSelect: () => void copyText(webUrl) },
        ...(state === "merged"
          ? []
          : [
              { type: "separator" as const, id: "state" },
              state === "open"
                ? {
                    id: "close",
                    label: t("close.action"),
                    icon: CircleSlash,
                    onSelect: () => void setOpen(hosted, pull, false),
                  }
                : {
                    id: "reopen",
                    label: t("reopen.action"),
                    icon: RotateCcw,
                    onSelect: () => void setOpen(hosted, pull, true),
                  },
            ]),
      ]}
    />
  );
}
