import { CircleCheck, ExternalLink, GitBranchPlus, Link2, MoreHorizontal, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Issue } from "@/bindings/forge/Issue";
import { Badge, Button, IconButton, Menu, PanelHeader, SkeletonRows } from "@/components";
import {
  browse,
  CommentCard,
  Composer,
  ForgeProblem,
  type Hosted,
  LabelsAndAssignees,
  Person,
  RefreshButton,
  runOnPlatform,
  StaleNotice,
  useHosted,
  When,
} from "@/components/forge";
import type { ViewProps } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { commentIssue, getIssue, listIssueComments, refreshPlace, usePlace } from "@/ipc/forge";
import { useViewSelection } from "@/stores/workspace";
import { openBranch, setOpen } from "./actions";
import { IssueIcon } from "./IssueList";

export default function IssueDetail({ repoId, viewId }: ViewProps) {
  const hosted = useHosted(repoId);
  const [[selected]] = useViewSelection(repoId, viewId);
  const number = Number(selected);
  if (!hosted || !number) return null;
  return <One key={`${hosted.remote}/${number}`} hosted={hosted} number={number} />;
}

function One({ hosted, number }: { hosted: Hosted; number: number }) {
  const { t } = useTranslation("issues");
  const query = usePlace(hosted, ["issues", number, "detail"], (place) => getIssue(place, number));
  const { data: issue, error, isFetching, dataUpdatedAt } = query;
  const refresh = () => void refreshPlace(hosted, "issues", number);
  const title = t("one", { number });
  if (!issue) {
    return (
      <>
        <PanelHeader title={title} />
        {error ? (
          <ForgeProblem error={error} account={hosted.account} onRetry={() => void query.refetch()} />
        ) : (
          <SkeletonRows />
        )}
      </>
    );
  }
  const { webUrl } = issue;
  return (
    <>
      <PanelHeader
        title={title}
        actions={
          <>
            <RefreshButton busy={isFetching} onClick={refresh} />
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
                {
                  id: "copy",
                  label: t("forge:copyLink"),
                  icon: Link2,
                  onSelect: () => void copyText(webUrl),
                },
              ]}
            />
          </>
        }
      />
      <StaleNotice error={error} updatedAt={dataUpdatedAt} onRetry={refresh} />
      <div className="min-h-0 flex-1 overflow-auto">
        <Content hosted={hosted} issue={issue} />
      </div>
    </>
  );
}

function Content({ hosted, issue }: { hosted: Hosted; issue: Issue }) {
  const { t } = useTranslation("issues");
  const { number, title, state, author, body, createdAt, webUrl, labels, assignees } = issue;
  const isOpen = state === "open";
  const base = webUrl.replace(/\/(-\/)?(issues|work_items)\/\d+.*$/, "");
  const comments = usePlace(hosted, ["issues", number, "comments"], (place) =>
    listIssueComments(place, number),
  );
  const send = async (text: string) =>
    (await runOnPlatform({
      place: hosted,
      title: t("comment.sending"),
      run: async () => {
        await commentIssue(hosted, number, text);
        return true;
      },
      reads: [["issues", number, "comments"]],
    })) === true;
  return (
    <>
      <section className="border-line border-b px-pad py-3 compact:py-2">
        <h3 className="select-text text-pretty break-words font-semibold text-lg">{title}</h3>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
          <Badge>
            <IssueIcon state={state} className="mr-1 size-3.5" />
            {t(`state.${state}`)}
          </Badge>
          <Person user={author} />
          <When date={createdAt} className="text-muted" />
        </div>
        <div className="mt-3 flex flex-wrap gap-2 compact:mt-2">
          {isOpen && (
            <Button
              size="sm"
              variant="primary"
              icon={GitBranchPlus}
              onClick={() => void openBranch(hosted, issue)}
            >
              {t("branch.action")}
            </Button>
          )}
          <Button
            size="sm"
            icon={isOpen ? CircleCheck : RotateCcw}
            onClick={() => void setOpen(hosted, issue, !isOpen)}
          >
            {t(isOpen ? "close.action" : "reopen.action")}
          </Button>
        </div>
      </section>
      <div className="flex max-w-4xl flex-col gap-3 p-pad">
        <div>
          <LabelsAndAssignees
            hosted={hosted}
            subject="issue"
            number={number}
            labels={labels}
            assignees={assignees}
          />
        </div>
        <CommentCard comment={{ author, body, createdAt }} base={base} />
        {!comments.data ? (
          comments.error ? (
            <ForgeProblem
              error={comments.error}
              account={hosted.account}
              onRetry={() => void comments.refetch()}
            />
          ) : (
            <SkeletonRows count={2} />
          )
        ) : (
          comments.data.items.map((comment) => <CommentCard key={comment.id} comment={comment} base={base} />)
        )}
        {comments.data?.truncated && <p className="text-muted text-sm">{t("forge:truncated")}</p>}
        <Composer
          draftKey={`${hosted.accountId}/${hosted.repo.owner}/${hosted.repo.name}/issue/${number}`}
          base={base}
          label={t("comment.label")}
          placeholder={t("comment.placeholder")}
          submitLabel={t("comment.send")}
          send={send}
        />
      </div>
    </>
  );
}
