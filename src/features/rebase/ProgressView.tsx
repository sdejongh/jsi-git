import { CircleAlert, CirclePause, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RebaseState } from "@/bindings/RebaseState";
import { Badge, Button, cn, PanelHeader } from "@/components";
import { reportError, showConflicts } from "@/extensions";
import { invalidateRepo } from "@/ipc/queries";
import { editTodo } from "@/ipc/rebase";
import type { Repository } from "@/ipc/types";
import { canStart } from "@/sequencer/checks";
import { type Draft, useDraft, useDrafts } from "@/sequencer/draft";
import { byOid, oidOf, type PlanItem, toItems, toSteps } from "@/sequencer/plan";
import { OrderButton } from "./OrderButton";
import { PlanList } from "./PlanList";
import { PlanRow, type RowActions } from "./PlanRow";
import { PlanLayout } from "./PlanSide";
import { Problems } from "./Problems";
import { ResultPreview } from "./ResultPreview";
import { StoppedPanel } from "./StoppedPanel";
import { useOrder } from "./store";
import { usePlan } from "./usePlan";

const noActions: RowActions = {
  onSelect: () => undefined,
  onChoose: () => undefined,
  onEditMessage: () => undefined,
  onCommand: () => undefined,
  onRemove: () => undefined,
};

const noItems: readonly PlanItem[] = [];

/** Kept apart from a plan that was not started. */
const todoKey = (repoId: string) => `todo:${repoId}`;

/** A rebase that waits: what is done, where it stopped, and what remains, which can still change. */
export function ProgressView({ repo, state }: { repo: Repository; state: RebaseState }) {
  const { t } = useTranslation("rebase");
  const key = todoKey(repo.id);
  const [order] = useOrder();
  const [focusOn, setFocusOn] = useState<{ ids: readonly string[] } | null>(null);
  const commits = useMemo(() => byOid(state.commits), [state.commits]);
  const done = useMemo(() => toItems(state.done, state.commits), [state.done, state.commits]);
  const remaining = JSON.stringify(state.todo);

  // The steps that remain are edited here, then given to git at once: there is nothing to save.
  const saved = useRef<string | null>(null);
  const draft = useDraft(key);
  useEffect(() => {
    if (saved.current === remaining) return;
    saved.current = remaining;
    const items = toItems(state.todo, state.commits);
    const opened: Draft = {
      target: {},
      options: {},
      head: state.originalHead ?? "",
      base: null,
      onto: state.onto,
      list: state.commits,
      commits,
      initial: items,
      items,
      past: [],
      future: [],
    };
    useDrafts.getState().open(key, opened);
  }, [remaining, state, commits, key]);

  const items = draft?.items ?? [];
  const all = useMemo<readonly PlanItem[]>(() => [...done, ...items], [done, items]);
  const { result, problems, isChecking } = usePlan(repo.id, {
    items: all,
    // Its order was accepted when it started.
    initial: noItems,
    commits,
    head: null,
    base: null,
    onto: state.onto,
    options: {},
    isContinuing: true,
  });
  const isValid = canStart(problems);

  /** One save at a time, in the order of the changes. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [isSaving, setSaving] = useState(0);
  useEffect(() => {
    // Only what the user changed: git can write the same steps in another way.
    if (!isValid || !draft || draft.past.length + draft.future.length === 0) return;
    const steps = toSteps(draft.items, commits);
    const text = JSON.stringify(steps);
    if (text === saved.current) return;
    const timer = setTimeout(() => {
      saved.current = text;
      setSaving((count) => count + 1);
      queue.current = queue.current
        .then(() => editTodo(repo.id, steps))
        .then(() => invalidateRepo(repo.id, ["operation"]))
        .catch((error: unknown) => {
          // What git still has comes back on screen.
          saved.current = null;
          invalidateRepo(repo.id, ["operation"]);
          reportError(error, repo.id);
        })
        .finally(() => setSaving((count) => count - 1));
    }, 250);
    return () => clearTimeout(timer);
  }, [draft, isValid, commits, repo.id]);

  const { change, undo, redo } = useDrafts.getState();
  const stoppedAt = done.findLastIndex((item) => oidOf(item) === state.commit);
  const current = state.commit === null ? done.length - 1 : stoppedAt;
  const doneRows = (order === "oldest" ? done : [...done].reverse()).filter(
    (item) => item.kind !== "label" && item.kind !== "reset",
  );
  const subject = commits.get(state.commit ?? "")?.commit.subject;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={t("progress.title", { branch: state.branch ?? "HEAD" })}
        meta={
          <Badge>
            {t("progress.count", {
              done: done.filter((item) => oidOf(item) !== null).length,
              count: commits.size,
            })}
          </Badge>
        }
        actions={<OrderButton />}
      />
      <section className="flex max-h-[65%] shrink-0 items-start gap-3 overflow-y-auto border-line border-b bg-modified-soft px-pad py-3 compact:py-2">
        {state.reason === "conflicts" ? (
          <TriangleAlert className="mt-0.5 size-icon shrink-0 text-conflict" aria-hidden />
        ) : ["execFailed", "commitRefused", "blocked"].includes(state.reason) ? (
          <CircleAlert className="mt-0.5 size-icon shrink-0 text-danger" aria-hidden />
        ) : (
          <CirclePause className="mt-0.5 size-icon shrink-0 text-modified" aria-hidden />
        )}
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{t(`waiting.${state.reason}.title`)}</h3>
          <p className="text-pretty text-sm">
            {subject && <span className="font-medium">{t("quoted", { text: subject })} </span>}
            {t(`waiting.${state.reason}.help`)}
          </p>
          <StoppedPanel repo={repo} state={state} />
        </div>
        {state.reason === "conflicts" && (
          <Button size="sm" variant="primary" onClick={() => showConflicts(repo.id)}>
            {t("resolve")}
          </Button>
        )}
      </section>
      <PlanLayout
        list={
          <PlanList
            items={items}
            commits={commits}
            onChange={(next, field) => change(key, next, field)}
            onUndo={() => undo(key)}
            onRedo={() => redo(key)}
            canUndo={(draft?.past.length ?? 0) > 0}
            canRedo={(draft?.future.length ?? 0) > 0}
            problems={problems}
            oldestFirst={order === "oldest"}
            label={t("progress.remaining", { count: items.length })}
            focusOn={focusOn}
            tools={
              <span className="text-muted text-xs" role="status">
                {t(!isValid ? "progress.notSaved" : isSaving > 0 ? "progress.saving" : "progress.saved")}
              </span>
            }
            before={
              <section aria-label={t("progress.done")}>
                <h4
                  className={cn(
                    "flex items-center gap-2 border-line bg-sunken/60 px-pad py-1 font-medium text-muted text-xs",
                    order === "newest" && "border-t",
                  )}
                >
                  {t("progress.done")}
                </h4>
                <div role="listbox" aria-label={t("progress.done")}>
                  {doneRows.map((item) => (
                    <PlanRow
                      key={item.id}
                      item={item}
                      commits={commits}
                      actions={noActions}
                      selected={false}
                      active={false}
                      rowId={`done-${item.id}`}
                      dragged={false}
                      marker={null}
                      isPublished={false}
                      problem={null}
                      melds={0}
                      isEditing={false}
                      oldestFirst={order === "oldest"}
                      isDone
                      isCurrent={done[current] === item}
                    />
                  ))}
                </div>
              </section>
            }
          />
        }
        side={
          <>
            <ResultPreview
              result={result}
              branch={state.branch}
              ontoLabel={state.onto?.slice(0, 8) ?? t("result.root")}
              before={commits.size}
              oldestFirst={order === "oldest"}
            />
            <div className="max-h-[45%] shrink-0 overflow-y-auto border-line border-t">
              <Problems problems={problems} isChecking={isChecking} onShow={(ids) => setFocusOn({ ids })} />
            </div>
          </>
        }
      />
    </div>
  );
}
