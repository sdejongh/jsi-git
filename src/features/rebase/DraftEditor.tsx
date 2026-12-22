import { ListRestart, Play, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import {
  Banner,
  Button,
  CommandPreview,
  chooseAction,
  Explain,
  IconButton,
  openDialog,
  PanelHeader,
  Tooltip,
} from "@/components";
import { navigate } from "@/extensions";
import { guard } from "@/extensions/actions";
import type { Repository } from "@/ipc/types";
import { canStart } from "@/sequencer/checks";
import { type Draft, loadPlan, useDrafts } from "@/sequencer/draft";
import { rebaseCommand, runPlan } from "@/sequencer/run";
import { changesPlan, OptionsDialog } from "./OptionsDialog";
import { OrderButton } from "./OrderButton";
import { PlanList } from "./PlanList";
import { PlanLayout } from "./PlanSide";
import { Problems } from "./Problems";
import { ResultPreview } from "./ResultPreview";
import { useOrder } from "./store";
import { usePlan } from "./usePlan";

/** The plan before it starts. Nothing has changed in the repository until then. */
export function DraftEditor({ repo, draft }: { repo: Repository; draft: Draft }) {
  const { t } = useTranslation("rebase");
  const repoId = repo.id;
  const { items, initial, commits, head, base, onto, options, target } = draft;
  const { change, undo, redo, close, open, setOptions } = useDrafts.getState();
  const [order] = useOrder();
  const [focusOn, setFocusOn] = useState<{ ids: readonly string[] } | null>(null);
  const [isStarting, setStarting] = useState(false);
  const [isLoading, setLoading] = useState(false);
  const { result, problems, published, isChecking } = usePlan(repoId, draft);
  const isEdited = draft.past.length > 0 || draft.future.length > 0;
  const isStale = target.branch === undefined && repo.headSha !== null && repo.headSha !== head;
  const branch = target.branch ?? repo.branch;
  const ontoName = target.onto ?? target.upstream;

  const reload = (next: RebaseOptions = options) =>
    guard(repoId, async () => {
      setLoading(true);
      try {
        open(repoId, await loadPlan(repoId, target, next));
      } finally {
        setLoading(false);
      }
    });
  const editOptions = async () => {
    const next = await openDialog<RebaseOptions>(<OptionsDialog options={options} isEdited={isEdited} />);
    if (!next) return;
    if (changesPlan(options, next)) await reload(next);
    else setOptions(repoId, next);
  };
  const leave = async () => {
    if (items !== initial) {
      const choice = await chooseAction({
        title: t("leave.title"),
        description: t("leave.help"),
        choices: [{ value: "leave", label: t("leave.confirm"), help: t("leave.confirmHelp") }],
      });
      if (!choice) return;
    }
    close(repoId);
  };
  const start = async () => {
    setStarting(true);
    const before = commits.size;
    const outcome = await runPlan({
      repoId,
      target,
      options,
      head,
      base,
      onto,
      items,
      commits,
      title: t("run.title", { branch: branch ?? "HEAD" }),
      done: t("run.done", { before, after: result.commits.length }),
      onError: (error) => error.kind === "staleDiff",
    });
    setStarting(false);
    // After an error the list stays: nothing was done, and it can be corrected.
    if (!outcome) return;
    close(repoId);
    if (outcome.outcome.type === "completed") navigate("history", {}, repoId);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("plan.title", { branch: branch ?? "HEAD" })}
        meta={
          <span className="hidden truncate text-muted text-sm @min-[560px]/main:inline">
            {t("plan.commits", { count: commits.size })}
          </span>
        }
        actions={
          <>
            <OrderButton />
            <IconButton
              icon={SlidersHorizontal}
              size="sm"
              label={t("options.title")}
              onClick={() => void editOptions()}
            />
          </>
        }
      />
      <Explain tipId="rebase.plan" className="mx-pad my-2">
        {t("plan.tip")}
      </Explain>
      {isStale && (
        <Banner
          tone="warning"
          title={t("stale.title")}
          className="border-line border-b"
          actions={
            <Button size="sm" icon={ListRestart} loading={isLoading} onClick={() => void reload()}>
              {t("stale.reload")}
            </Button>
          }
        >
          {t("stale.help")}
        </Banner>
      )}
      <PlanLayout
        list={
          <PlanList
            items={items}
            commits={commits}
            onChange={(next, field) => change(repoId, next, field)}
            onUndo={() => undo(repoId)}
            onRedo={() => redo(repoId)}
            canUndo={draft.past.length > 0}
            canRedo={draft.future.length > 0}
            problems={problems}
            published={published}
            oldestFirst={order === "oldest"}
            label={t("plan.list")}
            focusOn={focusOn}
          />
        }
        side={
          <>
            <ResultPreview
              result={result}
              branch={branch}
              ontoLabel={
                /^[0-9a-f]{40,}$/.test(ontoName ?? "") || !ontoName
                  ? (onto?.slice(0, 8) ?? t("result.root"))
                  : ontoName.replace(/^refs\/(heads|remotes)\//, "")
              }
              before={commits.size}
              oldestFirst={order === "oldest"}
            />
            <div className="max-h-[45%] shrink-0 overflow-y-auto border-line border-t">
              <Problems
                problems={problems}
                isChecking={isChecking}
                onShow={(ids) => setFocusOn({ ids })}
                fixes={{
                  pendingFixups: {
                    label: t("fix.pendingFixups"),
                    run: () => void reload({ ...options, autosquash: true }),
                  },
                  ...(options.autostash
                    ? {}
                    : {
                        localChanges: {
                          label: t("fix.localChanges"),
                          run: () => setOptions(repoId, { autostash: true }),
                        },
                      }),
                }}
              />
            </div>
          </>
        }
      />
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-line border-t bg-surface px-pad py-2.5 compact:py-1.5">
        <CommandPreview command={rebaseCommand(target, options, true)} className="min-w-0 flex-1 basis-60" />
        <Button onClick={() => void leave()}>{t("plan.close")}</Button>
        <Tooltip content={t(canStart(problems) ? "plan.startHelp" : "plan.blocked")}>
          <Button
            variant="primary"
            icon={Play}
            loading={isStarting}
            disabled={!canStart(problems) || isStale}
            onClick={() => void start()}
          >
            {t("plan.start")}
          </Button>
        </Tooltip>
      </footer>
    </div>
  );
}
