import {
  closestCenter,
  DndContext,
  type DragMoveEvent,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { ArrowDown, ArrowUp, FoldVertical, PenLine, Plus, Redo2, Trash2, Undo2 } from "lucide-react";
import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Button, IconButton, Menu } from "@/components";
import { emptySelection, retain, type SelectionState, select, selectAll } from "@/components/selection";
import type { Problem } from "@/sequencer/checks";
import {
  type Commits,
  defaultMessage,
  headIndex,
  insert,
  isMeld,
  meldsAfter,
  meldTogether,
  moveBy,
  moveTo,
  oidOf,
  type PlanItem,
  remove,
  setAction,
  setCommand,
  setMessage,
  setUseMessage,
  subjectOf,
} from "@/sequencer/plan";
import { MessageEditor } from "./MessageEditor";
import { PlanRow, type RowActions } from "./PlanRow";
import { useProblemText } from "./Problems";
import type { RowChoice } from "./words";

export interface PlanListProps {
  /** In the order git runs them. */
  items: readonly PlanItem[];
  commits: Commits;
  onChange: (items: PlanItem[], field?: string) => void;
  /** Undoes the last change of the list. False when there is none. */
  onUndo: () => boolean;
  onRedo: () => boolean;
  canUndo: boolean;
  canRedo: boolean;
  problems: readonly Problem[];
  published?: ReadonlySet<string>;
  oldestFirst: boolean;
  label: string;
  /** Asks to select these steps. A new object each time. */
  focusOn?: { ids: readonly string[] } | null;
  /** Steps already executed, shown at their end of the list. */
  before?: ReactNode;
  tools?: ReactNode;
}

const levels = { error: 3, warning: 2, note: 1 };
/** Letters of the todo list of git. D also removes what is not a commit. */
const letters: Record<string, RowChoice> = {
  p: "pick",
  r: "reword",
  e: "edit",
  s: "squash",
  f: "fixup",
};

/**
 * The steps of a plan, to choose what happens to each commit and in which order. Everything can be done
 * with the mouse and with the keyboard, on one row or on several.
 */
export function PlanList(props: PlanListProps) {
  const { items, commits, onChange, problems, published, oldestFirst, label, focusOn, before, tools } = props;
  const { t } = useTranslation("rebase");
  const describe = useProblemText();
  const base = useId();
  const list = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<SelectionState>(emptySelection);
  const [editing, setEditing] = useState<string | null>(null);
  const [said, setSaid] = useState("");

  const shown = useMemo(() => {
    // The first label only names the starting point.
    const visible = items.filter((item, i) => {
      if (item.kind === "label") return item.name !== "onto";
      return item.kind !== "reset" || (i > 1 && items.slice(0, i).some((other) => oidOf(other) !== null));
    });
    return oldestFirst ? visible : visible.reverse();
  }, [items, oldestFirst]);
  const keys = useMemo(
    () => shown.flatMap((item) => (item.kind === "label" || item.kind === "reset" ? [] : [item.id])),
    [shown],
  );
  const selection = useMemo(() => retain(chosen, keys), [chosen, keys]);
  const selected = selection.selected;
  const rowId = (id: string) => `${base}-${id}`;

  useEffect(() => {
    if (!focusOn || focusOn.ids.length === 0) return;
    const [first = null] = focusOn.ids;
    setChosen({ selected: new Set(focusOn.ids), active: first, anchor: first });
    list.current?.focus();
  }, [focusOn]);
  const { active } = selection;
  useEffect(() => {
    if (active !== null) document.getElementById(`${base}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, base]);

  const worst = useMemo(() => {
    const map = new Map<string, Problem>();
    for (const problem of problems) {
      for (const id of problem.items) {
        const known = map.get(id);
        // Shown on each row already.
        if (problem.kind === "published") continue;
        if (!known || levels[problem.level] > levels[known.level]) map.set(id, problem);
      }
    }
    return map;
  }, [problems]);

  /* ------------------------------------------------------------- changes */

  const subject = (id: string) => {
    const item = items.find((other) => other.id === id);
    return item ? subjectOf(commits.get(oidOf(item) ?? "")?.message ?? "") : "";
  };
  const say = (key: string, ids: readonly string[], values: Record<string, unknown> = {}) =>
    setSaid(t(key, { count: ids.length, subject: subject(ids[0] ?? ""), ...values }));

  const choose = (ids: readonly string[], choice: RowChoice) => {
    if (ids.length === 0) return;
    if (choice === "fixupMessage") {
      const [id] = ids;
      if (id === undefined) return;
      onChange(setUseMessage(setAction(items, [id], "fixup", commits), id, true));
    } else {
      let next = setAction(items, ids, choice, commits);
      if (choice === "fixup") for (const id of ids) next = setFixup(next, id);
      onChange(next);
      setEditing(choice === "reword" ? (ids[0] ?? null) : null);
    }
    say("said.chosen", ids, { action: t(`choice.${choice}`) });
  };
  const move = (ids: readonly string[], direction: "up" | "down") => {
    const later = oldestFirst ? direction === "down" : direction === "up";
    const next = moveBy(items, ids, later ? 1 : -1);
    if (next.every((item, i) => item === items[i])) return say("said.atEnd", ids);
    onChange(next);
    say(direction === "up" ? "said.up" : "said.down", ids);
  };
  const add = (step: { kind: "break" } | { kind: "exec"; command: string }) => {
    const last = items.findLast((item) => selected.has(item.id));
    const { items: next, id } = insert(items, step, last?.id);
    onChange(next);
    setChosen({ selected: new Set([id]), active: id, anchor: id });
    if (step.kind === "exec") {
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-command="${id}"]`)?.focus());
    }
  };
  const combine = () => {
    const ids = [...selected];
    if (ids.length === 1) return choose(ids, "squash");
    onChange(meldTogether(items, ids, "squash", commits));
    say("said.combined", ids);
  };
  /** The message is that of the commit which receives the others. */
  const editMessage = (id: string | null) => {
    const at = items.findIndex((item) => item.id === id);
    const owner = items[at]?.kind === "message" ? at : headIndex(items, at);
    setEditing(items[owner]?.id ?? null);
  };
  const erase = (ids: readonly string[]) => {
    const isCommit = (id: string) => items.some((item) => item.id === id && oidOf(item) !== null);
    onChange(setAction(remove(items, ids), ids.filter(isCommit), "drop", commits));
    say("said.dropped", ids);
  };

  /** The rows call these without being drawn again each time the list changes. */
  const latest = useRef<RowActions | null>(null);
  latest.current = {
    onSelect: (id, event: MouseEvent) => {
      setChosen(
        select(selection, keys, id, { toggle: event.ctrlKey || event.metaKey, extend: event.shiftKey }),
      );
      list.current?.focus();
    },
    onChoose: (id, choice) => choose(selected.has(id) && choice !== "reword" ? [...selected] : [id], choice),
    onEditMessage: (id) => (editing === id ? setEditing(null) : editMessage(id)),
    onCommand: (id, command) => onChange(setCommand(items, id, command), `command:${id}`),
    onRemove: (id) => onChange(remove(items, [id])),
  };
  const actions = useMemo<RowActions>(
    () => ({
      onSelect: (...args) => latest.current?.onSelect(...args),
      onChoose: (...args) => latest.current?.onChoose(...args),
      onEditMessage: (...args) => latest.current?.onEditMessage(...args),
      onCommand: (...args) => latest.current?.onCommand(...args),
      onRemove: (...args) => latest.current?.onRemove(...args),
    }),
    [],
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    const mod = event.ctrlKey || event.metaKey;
    const ids = [...selected];
    const index = active === null ? -1 : keys.indexOf(active);
    const goTo = (to: number) => {
      const key = keys[Math.min(keys.length - 1, Math.max(0, to))];
      if (key !== undefined) setChosen(select(selection, keys, key, { extend: event.shiftKey }));
    };
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (event.altKey && (key === "ArrowUp" || key === "ArrowDown"))
      move(ids, key === "ArrowUp" ? "up" : "down");
    else if (key === "ArrowDown") goTo(index + 1);
    else if (key === "ArrowUp") goTo(index === -1 ? keys.length - 1 : index - 1);
    else if (key === "Home") goTo(0);
    else if (key === "End") goTo(keys.length - 1);
    else if (key === " " && active !== null) setChosen(select(selection, keys, active, { toggle: true }));
    else if (mod && key === "a") setChosen(selectAll(selection, keys));
    else if (mod && key === "z") {
      // Never the last operation of git, whose key is the same: this list has its own.
      if (event.shiftKey) props.onRedo();
      else props.onUndo();
    } else if (mod && key === "y") props.onRedo();
    else if (key === "Enter") editMessage(active);
    else if (key === "Delete" || key === "Backspace" || (key === "d" && !mod && !event.altKey)) erase(ids);
    else if (!mod && !event.altKey && letters[key]) choose(ids, letters[key]);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  /* ---------------------------------------------------------------- drag */

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const [drag, setDrag] = useState<{ ids: string[]; over: string | null; side: "before" | "after" } | null>(
    null,
  );
  const onDragMove = ({ active: source, over }: DragMoveEvent) => {
    if (!over) return;
    const rect = source.rect.current.translated;
    const isBelow = rect !== null && rect.top + rect.height / 2 > over.rect.top + over.rect.height / 2;
    setDrag((now) => now && { ...now, over: String(over.id), side: isBelow ? "after" : "before" });
  };
  const onDragEnd = () => {
    setDrag(null);
    if (!drag?.over || (drag.ids.length === 1 && drag.over === drag.ids[0])) return;
    // On screen the newest can come first: "after" there is "before" in the plan.
    const isLater = oldestFirst ? drag.side === "after" : drag.side === "before";
    const at = items.findIndex((item) => item.id === drag.over);
    const beforeId = isLater ? (items[at + 1]?.id ?? null) : drag.over;
    onChange(moveTo(items, drag.ids, beforeId));
    say("said.moved", drag.ids);
  };

  const count = selected.size;
  const isCommitSelected = items.some((item) => selected.has(item.id) && oidOf(item) !== null);
  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        role="toolbar"
        aria-label={t("toolbar.label")}
        className="flex shrink-0 flex-wrap items-center gap-1 border-line border-b px-pad py-1.5 compact:py-1"
      >
        <IconButton
          icon={ArrowUp}
          size="sm"
          label={t("toolbar.up")}
          shortcut="alt+arrowup"
          disabled={count === 0}
          onClick={() => move([...selected], "up")}
        />
        <IconButton
          icon={ArrowDown}
          size="sm"
          label={t("toolbar.down")}
          shortcut="alt+arrowdown"
          disabled={count === 0}
          onClick={() => move([...selected], "down")}
        />
        <Button size="sm" variant="ghost" icon={FoldVertical} disabled={!isCommitSelected} onClick={combine}>
          {t(count > 1 ? "toolbar.combine" : "toolbar.combineOne")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={PenLine}
          disabled={!isCommitSelected || count > 1}
          onClick={() => editMessage(active)}
        >
          {t("toolbar.reword")}
        </Button>
        <Button
          size="sm"
          variant="danger-ghost"
          icon={Trash2}
          disabled={count === 0}
          onClick={() => erase([...selected])}
        >
          {t("toolbar.drop")}
        </Button>
        <Menu
          trigger={
            <Button size="sm" variant="ghost" icon={Plus}>
              {t("toolbar.add")}
            </Button>
          }
          entries={[
            {
              id: "break",
              label: t("toolbar.addBreak"),
              hint: "break",
              onSelect: () => add({ kind: "break" }),
            },
            {
              id: "exec",
              label: t("toolbar.addCommand"),
              hint: "exec",
              onSelect: () => add({ kind: "exec", command: "" }),
            },
          ]}
        />
        <span className="ml-auto flex items-center gap-1">
          <IconButton
            icon={Undo2}
            size="sm"
            label={t("toolbar.undo")}
            disabled={!props.canUndo}
            onClick={() => props.onUndo()}
          />
          <IconButton
            icon={Redo2}
            size="sm"
            label={t("toolbar.redo")}
            disabled={!props.canRedo}
            onClick={() => props.onRedo()}
          />
          {tools}
        </span>
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={({ active: source }) => {
          const id = String(source.id);
          const ids = selected.has(id) ? [...selected] : [id];
          if (!selected.has(id)) setChosen({ selected: new Set([id]), active: id, anchor: id });
          setDrag({ ids, over: null, side: "before" });
        }}
        onDragMove={onDragMove}
        onDragCancel={() => setDrag(null)}
        onDragEnd={onDragEnd}
      >
        <div className="min-h-0 flex-1 overflow-y-auto">
          {oldestFirst && before}
          <div
            ref={list}
            role="listbox"
            aria-label={label}
            aria-multiselectable
            aria-activedescendant={active === null ? undefined : rowId(active)}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown P R E S F D"
            tabIndex={0}
            onKeyDown={onKeyDown}
            onFocus={(event) => {
              if (event.target !== event.currentTarget) return;
              const [first] = keys;
              // The click that gives the focus may just have chosen a row.
              setChosen((now) =>
                first === undefined || retain(now, keys).active !== null ? now : select(now, keys, first),
              );
            }}
            className="outline-none"
          >
            {shown.map((item) => {
              const at = items.indexOf(item);
              const problem = worst.get(item.id);
              const oid = oidOf(item);
              const melds = isMeld(item) || oid === null ? 0 : meldsAfter(items, at).length;
              const isEditing = editing === item.id;
              return (
                <Fragment key={item.id}>
                  <PlanRow
                    item={item}
                    commits={commits}
                    actions={actions}
                    selected={selected.has(item.id)}
                    active={active === item.id}
                    rowId={rowId(item.id)}
                    dragged={drag?.ids.includes(item.id) ?? false}
                    marker={drag?.over === item.id && !drag.ids.includes(item.id) ? drag.side : null}
                    isPublished={oid !== null && (published?.has(oid) ?? false)}
                    problem={problem ? { level: problem.level, text: describe(problem) } : null}
                    melds={melds}
                    isEditing={isEditing}
                    oldestFirst={oldestFirst}
                  />
                  {isEditing && (
                    <MessageEditor
                      value={
                        (item.kind === "commit" || item.kind === "merge" || item.kind === "message"
                          ? item.message
                          : undefined) ?? defaultMessage(items, at, commits)
                      }
                      isChanged={"message" in item && item.message !== undefined}
                      melds={melds}
                      onChange={(message) =>
                        onChange(setMessage(items, item.id, message), `message:${item.id}`)
                      }
                      onReset={() => onChange(setMessage(items, item.id, undefined))}
                      onClose={() => {
                        setEditing(null);
                        list.current?.focus();
                      }}
                    />
                  )}
                </Fragment>
              );
            })}
          </div>
          {!oldestFirst && before}
        </div>
        <DragOverlay dropAnimation={null}>
          {drag && (
            <div className="inline-flex max-w-96 items-center gap-2 rounded-control border border-focus bg-raised px-3 py-1.5 shadow-raised">
              <span className="truncate">
                {drag.ids.length > 1
                  ? t("dragging", { count: drag.ids.length })
                  : subject(drag.ids[0] ?? "") || t("dragging", { count: 1 })}
              </span>
            </div>
          )}
        </DragOverlay>
      </DndContext>
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}

/** Choosing the plain fixup after the one that keeps its message. */
const setFixup = (items: PlanItem[], id: string): PlanItem[] =>
  items.map((item) =>
    item.id === id && item.kind === "commit" && item.action === "fixup"
      ? { ...item, useMessage: false }
      : item,
  );
