import { useTranslation } from "react-i18next";
import { Avatar, Sha, SkeletonRows } from "@/components";
import { ForgeProblem, type Hosted, When } from "@/components/forge";
import { listPullCommits, usePlace } from "@/ipc/forge";

export function PullCommits({ hosted, number }: { hosted: Hosted; number: number }) {
  const { t } = useTranslation("pulls");
  const { data, error, refetch } = usePlace(hosted, ["pulls", number, "commits"], (place) =>
    listPullCommits(place, number),
  );
  if (!data) {
    if (error) return <ForgeProblem error={error} account={hosted.account} onRetry={() => void refetch()} />;
    return <SkeletonRows />;
  }
  return (
    <div className="p-pad">
      <ul className="divide-y divide-line rounded-panel border border-line bg-raised">
        {data.items.map(({ sha, message, authorName, date }) => {
          const [subject = "", ...rest] = message.split("\n");
          const body = rest.join("\n").trim();
          return (
            <li key={sha} className="flex items-start gap-3 px-3 py-2 compact:py-1">
              <Avatar name={authorName} size={20} />
              <div className="min-w-0 flex-1 select-text">
                <p className="break-words font-medium">{subject}</p>
                {body && <p className="mt-0.5 whitespace-pre-wrap break-words text-muted text-sm">{body}</p>}
                <p className="text-muted text-sm">
                  {authorName} <When date={date} />
                </p>
              </div>
              <Sha value={sha} className="text-xs" />
            </li>
          );
        })}
      </ul>
      {data.truncated && <p className="pt-2 text-muted text-sm">{t("forge:truncated")}</p>}
    </div>
  );
}
