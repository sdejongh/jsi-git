import { useDraggable, useDroppable } from "@dnd-kit/core";
import {
  ChevronDown,
  CloudUpload,
  CornerLeftDown,
  CornerLeftUp,
  GitBranch,
  GitCommitVertical,
  GitMerge,
  GripVertical,
  type LucideIcon,
  Pause,
  PenLine,
  TriangleAlert,
  X,
} from "lucide-react";
import { type MouseEvent, memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Badge, cn, IconButton, Input, Menu, Sha, toneClass } from "@/components";
import {
  type CommitItem,
  type Commits,
  isMeld,
  isMovable,
  type MergeItem,
  oidOf,
  type PlanItem,
  subjectOf,
} from "@/sequencer/plan";
import { choiceEntries, choiceOf, choices, type RowChoice, useWords } from "./words";

export interface RowActions {
  onSelect: (id: string, event: MouseEvent) => void;
  onChoose: (id: string, choice: RowChoice) => void;
  onEditMessage: (id: string) => void;
  onCommand: (id: string, command: string) => void;
  onRemove: (id: string) => void;
}

export interface PlanRowProps {
  item: PlanItem;
  commits: Commits;
  actions: RowActions;
  selected: boolean;
  active: boolean;
  rowId: string;
  /** Moves with the selection that is dragged. */
  dragged: boolean;
  /** Where what is dragged would land. */
  marker: "before" | "after" | null;
  isPublished: boolean;
  /** The worst that is known about it, in words. */
  problem: { level: "error" | "warning" | "note"; text: string } | null;
  /** Commits melded into this one. */
  melds: number;
  isEditing: boolean;
  oldestFirst: boolean;
  /** Already done: nothing can be changed. */
  isDone?: boolean;
  isCurrent?: boolean;
}

/** One step of the plan. The list handles the keyboard, so no control inside a row takes the focus. */
export const PlanRow = memo(function PlanRow(props: PlanRowProps) {
  const { item, actions, selected, active, rowId, dragged, marker, isDone = false, isCurrent } = props;
  const canMove = !isDone && isMovable(item);
  const drag = useDraggable({ id: item.id, disabled: !canMove });
  const drop = useDroppable({ id: item.id, disabled: isDone });
  if (item.kind === "label" || item.kind === "reset")
    return <Separator item={item} commits={props.commits} dropRef={drop.setNodeRef} />;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the list that holds the rows handles the keyboard
    <div
      id={rowId}
      role="option"
      aria-selected={selected}
      aria-current={isCurrent ? "step" : undefined}
      tabIndex={-1}
      ref={(node) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
      }}
      {...(canMove ? drag.listeners : {})}
      onClick={(event) => actions.onSelect(item.id, event)}
      className={cn(
        "group relative flex min-h-row select-none items-center gap-2 px-pad [contain-intrinsic-size:auto_var(--row-h)] [content-visibility:auto] compact:gap-1.5",
        "border-line/60 border-b last:border-b-0",
        selected ? "bg-selected" : !isDone && "hover:bg-hover",
        active && "outline-2 outline-focus -outline-offset-2",
        dragged && "opacity-40",
        isDone && !isCurrent && "opacity-65",
        isCurrent && "bg-modified-soft",
      )}
    >
      {marker && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-focus",
            marker === "before" ? "-top-px" : "-bottom-px",
          )}
        />
      )}
      <GripVertical
        aria-hidden
        className={cn(
          "-ml-1.5 size-4 shrink-0 text-subtle",
          canMove ? "cursor-grab opacity-60 group-hover:opacity-100" : "invisible",
        )}
      />
      <Content {...props} isDone={isDone} />
    </div>
  );
});

function Content(props: PlanRowProps & { isDone: boolean }) {
  const { t } = useTranslation("rebase");
  const { item, actions, isDone } = props;
  switch (item.kind) {
    case "commit":
    case "merge":
      return <CommitContent {...props} item={item} />;
    case "exec":
      return (
        <StepContent
          icon={ChevronDown}
          label={t("step.exec")}
          onRemove={isDone ? undefined : () => actions.onRemove(item.id)}
        >
          {isDone ? (
            <code className="truncate font-mono text-sm">{item.command}</code>
          ) : (
            <Input
              mono
              data-command={item.id}
              aria-label={t("step.command")}
              placeholder={t("step.commandExample")}
              value={item.command}
              onChange={(event) => actions.onCommand(item.id, event.target.value)}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.key !== "Escape" && event.stopPropagation()}
              className="h-control-sm max-w-md"
            />
          )}
        </StepContent>
      );
    case "break":
      return (
        <StepContent
          icon={Pause}
          label={t("step.break")}
          onRemove={isDone ? undefined : () => actions.onRemove(item.id)}
        >
          <span className="truncate text-muted text-sm">{t("step.breakHelp")}</span>
        </StepContent>
      );
    case "message":
      return (
        <StepContent icon={PenLine} label={t("step.message")}>
          <span className="truncate">{subjectOf(item.message)}</span>
        </StepContent>
      );
    case "updateRef":
      return (
        <StepContent
          icon={GitBranch}
          label={item.name.replace(/^refs\/heads\//, "")}
          onRemove={isDone ? undefined : () => actions.onRemove(item.id)}
          removeLabel={t("step.leaveBranch")}
        >
          <span className="truncate text-muted text-sm">{t("step.updateRef")}</span>
        </StepContent>
      );
    default:
      return null;
  }
}

function StepContent({
  icon: Icon,
  label,
  onRemove,
  removeLabel,
  children,
}: {
  icon: LucideIcon;
  label: string;
  onRemove?: () => void;
  removeLabel?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation("rebase");
  return (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-2 rounded-control border border-line border-dashed px-2 py-0.5">
        <Icon className="size-3.5 shrink-0 text-muted" aria-hidden />
        <span className="max-w-[45%] shrink-0 truncate font-medium text-sm">{label}</span>
        <span className="flex min-w-0 flex-1 items-center">{children}</span>
      </span>
      {onRemove && (
        <IconButton
          icon={X}
          size="sm"
          tabIndex={-1}
          label={removeLabel ?? t("step.remove")}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
        />
      )}
    </>
  );
}

const mergeChoices: RowChoice[] = ["pick", "reword", "drop"];

function CommitContent({
  item,
  commits,
  actions,
  isPublished,
  problem,
  melds,
  isEditing,
  oldestFirst,
  isDone,
  isCurrent,
}: PlanRowProps & { item: CommitItem | MergeItem; isDone: boolean }) {
  const { t } = useTranslation("rebase");
  const words = useWords();
  const oid = oidOf(item);
  const original = oid === null ? undefined : commits.get(oid);
  const choice: RowChoice =
    item.kind === "commit"
      ? choiceOf(item)
      : item.dropped
        ? "drop"
        : item.message !== undefined
          ? "reword"
          : "pick";
  const isDropped = choice === "drop";
  const melded = isMeld(item);
  const { icon: Icon, label, tone, plain } = words(choice);
  const subject =
    item.message !== undefined && !melded
      ? subjectOf(item.message)
      : (original?.commit.subject ?? t("unknownCommit"));
  const isReworded = item.message !== undefined && !melded;
  const MeldIcon = oldestFirst ? CornerLeftUp : CornerLeftDown;
  const chip = cn(
    "inline-flex h-control-sm shrink-0 items-center gap-1.5 rounded-control px-2 font-medium text-sm",
    toneClass[tone],
    choice === "pick" && "bg-transparent text-muted",
    "guided:w-40 compact:w-20 visual:w-36",
  );
  const face = (
    <>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
    </>
  );
  return (
    <>
      {isDone ? (
        <span className={chip}>{face}</span>
      ) : (
        <Menu
          trigger={
            <button
              type="button"
              tabIndex={-1}
              title={plain}
              aria-label={t("chooseFor", { action: plain, subject })}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              className={cn(chip, "border border-line hover:border-line-control")}
            >
              {face}
              <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden />
            </button>
          }
          entries={() =>
            choiceEntries(words, choice, item.kind === "merge" ? mergeChoices : choices, (next) =>
              actions.onChoose(item.id, next),
            )
          }
        />
      )}
      {melded && <MeldIcon className="ml-1 size-4 shrink-0 text-renamed" aria-hidden />}
      {item.kind === "merge" ? (
        <GitMerge className="size-4 shrink-0 text-subtle" aria-hidden />
      ) : (
        !melded && <GitCommitVertical className="size-4 shrink-0 text-subtle" aria-hidden />
      )}
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span
          title={subject}
          className={cn("min-w-0 truncate", isDropped && "text-subtle line-through", melded && "text-muted")}
        >
          {subject || <em className="text-danger">{t("noMessage")}</em>}
        </span>
        {isCurrent && (
          <Badge tone="modified" className="bg-raised">
            {t("here")}
          </Badge>
        )}
        {item.kind === "merge" && !isDropped && (
          <Badge className="min-w-0 shrink-[4] @max-[620px]:hidden">
            {t("mergeOf", { names: item.heads.join(", ") })}
          </Badge>
        )}
        {melds > 0 && <Badge tone="renamed">{t("melds", { count: melds })}</Badge>}
        {isReworded && !isDropped && <Badge tone="accent">{t("newMessage")}</Badge>}
      </span>
      {problem && (
        <span title={problem.text} className="shrink-0">
          <TriangleAlert
            className={cn(
              "size-4",
              problem.level === "error"
                ? "text-danger"
                : problem.level === "warning"
                  ? "text-conflict"
                  : "text-subtle",
            )}
            aria-label={problem.text}
          />
        </span>
      )}
      {isPublished && (
        <span title={t("published")} className="shrink-0 @max-[460px]:hidden">
          <CloudUpload className="size-4 text-subtle" aria-label={t("published")} />
        </span>
      )}
      {!isDone && !isDropped && !melded && (
        <IconButton
          icon={PenLine}
          size="sm"
          tabIndex={-1}
          tooltip={false}
          pressed={isEditing}
          label={t("editMessage")}
          title={t("editMessage")}
          className={cn(!isEditing && "opacity-0 group-hover:opacity-100")}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            actions.onEditMessage(item.id);
          }}
        />
      )}
      {oid !== null && <Sha value={oid} className="shrink-0 text-xs @max-[560px]:hidden" />}
    </>
  );
}

/** Git names the points of the history that merges come back to: here, a quiet line between the commits. */
function Separator({
  item,
  commits,
  dropRef,
}: {
  item: PlanItem & { kind: "label" | "reset" };
  commits: Commits;
  dropRef: (node: HTMLElement | null) => void;
}) {
  const { t } = useTranslation("rebase");
  const isStart = item.kind === "reset" && (item.target === "onto" || item.target === "[new root]");
  const name = item.kind === "label" ? item.name : item.target;
  // Git names a line after its branch, and a fork after the id of its commit.
  const fork = /^[0-9a-f]{7,}$/.test(name)
    ? [...commits.values()].find(({ commit }) => commit.oid.startsWith(name))?.commit.subject
    : undefined;
  const text =
    item.kind === "label"
      ? fork === undefined
        ? t("line.end", { name })
        : t("line.fork")
      : isStart
        ? t("line.fromStart")
        : t("line.from", { name: fork ?? name });
  return (
    <div
      ref={dropRef}
      role="presentation"
      className="flex items-center gap-2 bg-sunken/60 px-pad py-1 text-subtle text-xs"
    >
      <GitBranch className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{text}</span>
    </div>
  );
}
