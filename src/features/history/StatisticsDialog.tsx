import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ShortlogOptions } from "@/bindings/ShortlogOptions";
import { Avatar, Checkbox, Dialog, ErrorState, Segmented, SkeletonRows, useDialogHandle } from "@/components";
import { useShortlog } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { useHistory } from "./store";

type Period = "all" | "year" | "month";
const days = { year: 365, month: 30 };

/** Commits per author, from `git shortlog`. Choosing one filters the history. */
export function StatisticsDialog({ repoId }: { repoId: RepoId }) {
  const { t, i18n } = useTranslation("history");
  const { open, close } = useDialogHandle();
  const [period, setPeriod] = useState<Period>("all");
  const [merges, setMerges] = useState(true);
  const options = useMemo<ShortlogOptions>(() => {
    const value: ShortlogOptions = {};
    // Rounded to the day, so that the query keeps its key.
    if (period !== "all") value.since = (Math.floor(Date.now() / 86_400_000) - days[period]) * 86_400;
    if (!merges) value.merges = false;
    return value;
  }, [period, merges]);
  const { data, error, refetch } = useShortlog(repoId, options);
  const total = data?.reduce((sum, author) => sum + author.commits, 0) ?? 0;
  const most = data?.[0]?.commits ?? 1;
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("statistics.title")}
      description={data && t("statistics.summary", { count: total, authors: data.length })}
      size="md"
    >
      <div className="mb-3 flex flex-wrap items-center gap-4">
        <Segmented
          label={t("statistics.period")}
          value={period}
          onValueChange={setPeriod}
          options={[
            { value: "all", label: t("statistics.all") },
            { value: "year", label: t("statistics.year") },
            { value: "month", label: t("statistics.month") },
          ]}
        />
        <Checkbox label={t("statistics.merges")} checked={merges} onCheckedChange={setMerges} />
      </div>
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data ? (
        <SkeletonRows count={5} />
      ) : (
        <table className="w-full text-sm">
          <caption className="sr-only">{t("statistics.title")}</caption>
          <thead className="text-left text-subtle">
            <tr>
              <th className="pb-1 font-medium">{t("statistics.author")}</th>
              <th className="w-[30%] pb-1 font-medium">
                <span className="sr-only">{t("statistics.share")}</span>
              </th>
              <th className="pb-1 text-right font-medium">{t("statistics.commits")}</th>
            </tr>
          </thead>
          <tbody>
            {data.map((author) => (
              <tr key={`${author.name}<${author.email}>`} className="border-line border-t">
                <td className="max-w-0 py-1">
                  <button
                    type="button"
                    title={t("statistics.filter", { name: author.name })}
                    onClick={() => {
                      useHistory.getState().setFilters(repoId, { author: author.email });
                      close();
                    }}
                    className="flex w-full min-w-0 items-center gap-2 rounded-row text-left hover:underline"
                  >
                    <Avatar name={author.name} size={20} />
                    <span className="truncate">{author.name}</span>
                  </button>
                </td>
                <td className="px-3">
                  <div aria-hidden className="h-1.5 rounded-full bg-sunken">
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{ width: `${(author.commits / most) * 100}%` }}
                    />
                  </div>
                </td>
                <td className="tabular text-right">{author.commits.toLocaleString(i18n.language)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Dialog>
  );
}
