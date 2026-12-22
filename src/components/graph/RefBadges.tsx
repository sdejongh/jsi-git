import { Check, Cloud, GitBranch, type LucideIcon, Tag } from "lucide-react";
import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import type { RefLabel } from "@/bindings/RefLabel";
import { cn } from "@/components/cn";
import { useDragSource, useDropTarget } from "@/extensions/dnd";
import { TargetMenu } from "@/extensions/targets";
import type { Branch, RepoId, Tag as TagEntry } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { groupRefs, type RefGroup } from "./refs";

const icons: Record<RefLabel["kind"], LucideIcon> = {
  head: Check,
  localBranch: GitBranch,
  remoteBranch: Cloud,
  tag: Tag,
};
/** Written out because Tailwind reads class names from the source. */
const laneBorders = [
  "visual:border-lane-1",
  "visual:border-lane-2",
  "visual:border-lane-3",
  "visual:border-lane-4",
  "visual:border-lane-5",
  "visual:border-lane-6",
  "visual:border-lane-7",
  "visual:border-lane-8",
];

export function RefBadge({
  group,
  color,
  className,
}: {
  group: RefGroup;
  color?: number;
  className?: string;
}) {
  const Icon = group.isHead ? Check : icons[group.kind];
  return (
    <span
      title={group.labels.map((label) => label.name).join("\n")}
      className={cn(
        "inline-flex h-[1.65em] min-w-0 max-w-48 items-center gap-1 rounded-[5px] border px-1.5 text-xs",
        group.isHead
          ? "border-accent bg-accent font-semibold text-accent-fg"
          : "border-line-control/70 bg-raised text-fg",
        !group.isHead && group.kind !== "tag" && color !== undefined && laneBorders[color % 8],
        group.kind === "tag" && "rounded-full bg-sunken",
        className,
      )}
    >
      <Icon className="size-3 shrink-0" strokeWidth={group.isHead ? 3 : 2} aria-hidden />
      <span className="truncate">{group.name}</span>
      {group.remotes.length > 0 && <Cloud className="size-3 shrink-0 opacity-70" aria-hidden />}
    </span>
  );
}

export interface RefBadgesProps {
  refs: readonly RefLabel[];
  /** Badges shown before the rest is counted. All of them by default. */
  max?: number;
  color?: number;
  /** Needed for the menus. In Visual, branches can also be dragged and dropped on one another. */
  repoId?: RepoId;
  /** By full name. */
  branches?: ReadonlyMap<string, Branch>;
  tags?: ReadonlyMap<string, TagEntry>;
  className?: string;
}

export function RefBadges({ refs, max, color, repoId, branches, tags, className }: RefBadgesProps) {
  const { t } = useTranslation("history");
  const groups = groupRefs(refs);
  const shown = max === undefined ? groups : groups.slice(0, max);
  const rest = groups.slice(shown.length);
  return (
    <>
      {shown.map((group) => {
        const fullName = group.labels[0]?.fullName ?? "";
        const branch = branches?.get(fullName);
        const tag = tags?.get(fullName);
        if (tag && repoId) {
          return (
            <TargetMenu key={group.key} type="tag" target={{ repoId, tag }}>
              <span className="flex min-w-0">
                <RefBadge group={group} color={color} className={className} />
              </span>
            </TargetMenu>
          );
        }
        return branch && repoId ? (
          <BranchBadge
            key={group.key}
            group={group}
            color={color}
            className={className}
            repoId={repoId}
            branch={branch}
          />
        ) : (
          <RefBadge key={group.key} group={group} color={color} className={className} />
        );
      })}
      {rest.length > 0 && (
        <span
          title={rest.flatMap((group) => group.labels.map((label) => label.name)).join("\n")}
          className="tabular inline-flex h-[1.65em] shrink-0 items-center rounded-[5px] border border-line-control/70 bg-sunken px-1 text-muted text-xs"
        >
          <span aria-hidden>+{rest.length}</span>
          <span className="sr-only">{t("graph.moreRefs", { count: rest.length })}</span>
        </span>
      )}
    </>
  );
}

function BranchBadge({
  group,
  color,
  className,
  repoId,
  branch,
}: {
  group: RefGroup;
  color?: number;
  className?: string;
  repoId: RepoId;
  branch: Branch;
}) {
  const target = { repoId, branch };
  const id = `graph:${branch.fullName}`;
  const preview = (
    <>
      <GitBranch className="size-icon" aria-hidden />
      {branch.name}
    </>
  );
  const isVisual = useSettings((state) => state.mode === "visual");
  const drag = useDragSource("branch", target, { id, preview, disabled: !isVisual });
  const drop = useDropTarget("branch", target, { id });
  return (
    <TargetMenu type="branch" target={target}>
      <span ref={drop.ref as Ref<HTMLSpanElement>} className="flex min-w-0">
        <span {...drag.props} className="flex min-w-0">
          <RefBadge
            group={group}
            color={color}
            className={cn(className, drop.over && "outline-2 outline-focus", drag.dragging && "opacity-50")}
          />
        </span>
      </span>
    </TargetMenu>
  );
}
