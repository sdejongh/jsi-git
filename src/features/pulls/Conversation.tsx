import { Check, MessageSquare, X } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { PullRequest } from "@/bindings/forge/PullRequest";
import type { Review } from "@/bindings/forge/Review";
import { Badge, SkeletonRows } from "@/components";
import {
  CommentCard,
  Composer,
  ForgeProblem,
  type Hosted,
  LabelsAndAssignees,
  Property,
  runOnPlatform,
  useWords,
} from "@/components/forge";
import { commentPull, listPullReviews, listPullThreads, usePlace } from "@/ipc/forge";
import { timeline } from "./model";
import { Thread } from "./Thread";

const verdicts: Partial<
  Record<Review["state"], { tone: "added" | "removed" | "neutral"; icon: typeof Check }>
> = {
  approved: { tone: "added", icon: Check },
  changesRequested: { tone: "removed", icon: X },
};

/** The page of the repository, from the one of the pull request. */
export const baseOf = ({ webUrl }: PullRequest) => webUrl.replace(/\/(-\/merge_requests|pulls?)\/\d+.*$/, "");

export function Conversation({
  hosted,
  pull,
  onShowFile,
}: {
  hosted: Hosted;
  pull: PullRequest;
  onShowFile: (path: string) => void;
}) {
  const { t } = useTranslation("pulls");
  const { number, labels, assignees, reviewers } = pull;
  const { account } = hosted;
  const words = useWords(account.platform);
  const base = baseOf(pull);
  const threads = usePlace(hosted, ["pulls", number, "threads"], (place) => listPullThreads(place, number));
  const reviews = usePlace(hosted, ["pulls", number, "reviews"], (place) => listPullReviews(place, number));
  const events = useMemo(
    () => threads.data && reviews.data && timeline(threads.data.items, reviews.data.items),
    [threads.data, reviews.data],
  );
  const error = threads.error ?? reviews.error;
  const retry = () => {
    void threads.refetch();
    void reviews.refetch();
  };
  const send = async (body: string) =>
    (await runOnPlatform({
      place: hosted,
      title: t("comment.sending"),
      run: async () => {
        await commentPull(hosted, number, body);
        return true;
      },
      reads: [["pulls", number, "threads"]],
    })) === true;
  return (
    <div className="flex max-w-4xl flex-col gap-3 p-pad">
      <div>
        <LabelsAndAssignees
          hosted={hosted}
          subject="pullRequest"
          number={number}
          labels={labels}
          assignees={assignees}
        />
        {reviewers.length > 0 && (
          <Property name={t("reviewers")}>{reviewers.map(({ login }) => login).join(", ")}</Property>
        )}
      </div>
      <CommentCard
        comment={{ author: pull.author, body: pull.body, createdAt: pull.createdAt }}
        base={base}
      />
      {!events ? (
        error ? (
          <ForgeProblem error={error} account={account} onRetry={retry} />
        ) : (
          <SkeletonRows count={3} />
        )
      ) : (
        events.map((event) =>
          event.type === "thread" ? (
            <Thread
              key={event.thread.id}
              hosted={hosted}
              number={number}
              thread={event.thread}
              base={base}
              onShowFile={onShowFile}
            />
          ) : (
            <ReviewCard key={`review/${event.review.id}`} review={event.review} base={base} />
          ),
        )
      )}
      {(threads.data?.truncated || reviews.data?.truncated) && (
        <p className="text-muted text-sm">{t("forge:truncated")}</p>
      )}
      <Composer
        draftKey={`${hosted.accountId}/${hosted.repo.owner}/${hosted.repo.name}/pull/${number}`}
        base={base}
        label={t("comment.label")}
        placeholder={t("comment.placeholder", words)}
        submitLabel={t("comment.send")}
        send={send}
      />
    </div>
  );
}

function ReviewCard({ review, base }: { review: Review; base: string }) {
  const { t } = useTranslation("pulls");
  const { tone = "neutral", icon = MessageSquare } = verdicts[review.state] ?? {};
  const { author, body, submittedAt } = review;
  const verdict = (
    <Badge tone={tone} icon={icon}>
      {t(`verdict.${review.state}`)}
    </Badge>
  );
  return (
    <CommentCard comment={{ author, body, createdAt: submittedAt }} base={base} title={verdict} isOptional />
  );
}
