import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, cn } from "@/components";
import type { Problem, ProblemKind } from "@/sequencer/checks";

/** One sentence for each problem, for the panel and for the marks on the rows. */
export function useProblemText() {
  const { t } = useTranslation("rebase");
  return ({ kind, count, names }: Problem) => {
    const shown = names.slice(0, 3).join(", ");
    return t(`problem.${kind}`, { count, names: names.length > 3 ? `${shown}…` : shown });
  };
}

const looks = {
  error: { icon: CircleAlert, className: "text-danger" },
  warning: { icon: TriangleAlert, className: "text-conflict" },
  note: { icon: Info, className: "text-muted" },
};

export interface ProblemFix {
  label: string;
  run: () => void;
}

/** What should be known before starting, the most serious first. Says so too when all is well. */
export function Problems({
  problems,
  isChecking,
  fixes = {},
  onShow,
}: {
  problems: readonly Problem[];
  /** The files of the commits are still being read. */
  isChecking: boolean;
  fixes?: Partial<Record<ProblemKind, ProblemFix>>;
  onShow: (ids: readonly string[]) => void;
}) {
  const { t } = useTranslation("rebase");
  const describe = useProblemText();
  const order = { error: 0, warning: 1, note: 2 };
  const sorted = [...problems].sort((a, b) => order[a.level] - order[b.level]);
  if (sorted.length === 0) {
    return (
      <p className="flex items-center gap-2 px-pad py-2.5 text-muted text-sm compact:py-1.5">
        <CircleCheck className="size-4 shrink-0 text-added" aria-hidden />
        {t(isChecking ? "checking" : "noProblem")}
      </p>
    );
  }
  return (
    <ul aria-label={t("problems")} className="divide-y divide-line">
      {sorted.map((problem) => {
        const { icon: Icon, className } = looks[problem.level];
        const fix = fixes[problem.kind];
        return (
          <li key={problem.kind} className="flex items-start gap-2 px-pad py-2 text-sm compact:py-1.5">
            <Icon className={cn("mt-0.5 size-4 shrink-0", className)} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-pretty">
                <span className="sr-only">{t(`level.${problem.level}`)} </span>
                {describe(problem)}
              </p>
              <p className="hidden text-pretty text-muted guided:block">{t(`problemHelp.${problem.kind}`)}</p>
              {(fix || problem.items.length > 0) && (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {fix && (
                    <Button size="sm" onClick={fix.run}>
                      {fix.label}
                    </Button>
                  )}
                  {problem.items.length > 0 && (
                    <Button size="sm" variant="ghost" onClick={() => onShow(problem.items)}>
                      {t("showSteps", { count: problem.items.length })}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
