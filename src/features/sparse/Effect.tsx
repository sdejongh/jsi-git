import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SparseOptions } from "@/bindings/SparseOptions";
import {
  Button,
  Checkbox,
  CommandPreview,
  Disclosure,
  ErrorState,
  Fact,
  Facts,
  PathList,
  SkeletonRows,
} from "@/components";
import { repoKey } from "@/ipc/queries";
import { previewSparse } from "@/ipc/sparse";
import type { RepoId } from "@/ipc/types";
import { useGitAtLeast } from "@/sequencer/version";
import { setCommand } from "./actions";

/** The value once it has not changed for a moment, so that each key typed does not run git. */
function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/** What the choice would do, before it is applied. */
export function Effect({
  repoId,
  entries,
  options,
  isUnchanged,
  sparseIndex,
  onSparseIndexChange,
  onReset,
  onApply,
}: {
  repoId: RepoId;
  entries: readonly string[];
  options: SparseOptions;
  isUnchanged: boolean;
  sparseIndex: boolean;
  onSparseIndexChange: (value: boolean) => void;
  onReset: () => void;
  onApply: () => void;
}) {
  const { t } = useTranslation("sparse");
  const isPatterns = options.patterns === true;
  const canTell = useGitAtLeast(2, 41) || !isPatterns;
  const asked = useSettled(entries, 250);
  const { data, error, isFetching } = useQuery({
    queryKey: repoKey(repoId, "status", "sparsePreview", isPatterns, asked),
    queryFn: () => previewSparse(repoId, [...asked], { patterns: isPatterns }),
    enabled: canTell,
    placeholderData: keepPreviousData,
    // New files, ignored ones above all, may have come since.
    staleTime: 0,
  });
  return (
    <aside
      aria-label={t("effect.title")}
      className="flex w-80 shrink-0 flex-col border-line border-l compact:w-72"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-pad" aria-busy={isFetching}>
        <h3 className="font-semibold">{t("effect.title")}</h3>
        {!canTell ? (
          <p className="text-pretty text-muted">{t("effect.cannotTell")}</p>
        ) : error ? (
          <ErrorState error={error} />
        ) : !data ? (
          <SkeletonRows count={3} />
        ) : (
          <>
            <p className="text-pretty">{t("effect.kept", { count: data.kept, total: data.total })}</p>
            {data.leaving === 0 && data.arriving === 0 ? (
              <p className="text-muted">{t(isUnchanged ? "effect.nothing" : "effect.same")}</p>
            ) : (
              <Facts>
                <Fact name={t("effect.arriving")}>
                  <span className="tabular text-added">+{data.arriving}</span>
                </Fact>
                <Fact name={t("effect.leaving")}>
                  <span className="tabular text-modified">−{data.leaving}</span>
                </Fact>
              </Facts>
            )}
            {!isUnchanged && data.ignored.length > 0 && (
              <div>
                <p className="text-pretty text-danger text-sm">{t("effect.ignored")}</p>
                <PathList title={t("effect.deleted", { count: data.ignored.length })} paths={data.ignored} />
              </div>
            )}
            {data.changed.length > 0 && (
              <PathList title={t("effect.changed", { count: data.changed.length })} paths={data.changed} />
            )}
          </>
        )}
        {!isPatterns && <p className="text-pretty text-muted text-sm">{t("effect.help")}</p>}
        <Disclosure defaultOpen={false}>
          <Checkbox
            checked={sparseIndex}
            onCheckedChange={onSparseIndexChange}
            disabled={isPatterns}
            label={t("sparseIndex")}
            help={t("sparseIndexHelp")}
          />
        </Disclosure>
        <CommandPreview command={setCommand(entries, options)} />
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-line border-t p-pad">
        <Button disabled={isUnchanged} onClick={onReset}>
          {t("reset")}
        </Button>
        <Button variant="primary" disabled={isUnchanged} onClick={onApply}>
          {t("apply.submit")}
        </Button>
      </div>
    </aside>
  );
}
