import { Check, Cloud, GitBranch, Tag } from "lucide-react";
import { cn } from "@/components";
import { laneIndexOf } from "@/components/Avatar";
import type { RefLabel } from "@/ipc/types";

const icons = { head: Check, branch: GitBranch, remoteBranch: Cloud, tag: Tag };
const lanes = [
  "visual:border-lane-1",
  "visual:border-lane-2",
  "visual:border-lane-3",
  "visual:border-lane-4",
  "visual:border-lane-5",
  "visual:border-lane-6",
  "visual:border-lane-7",
  "visual:border-lane-8",
];

export function RefBadge({ label }: { label: RefLabel }) {
  const Icon = icons[label.kind];
  const lane = lanes[laneIndexOf(label.name.replace(/^origin\//, ""))];
  return (
    <span
      title={label.name}
      className={cn(
        "inline-flex h-[1.65em] min-w-10 max-w-48 items-center gap-1 rounded-[5px] border px-1.5 text-xs",
        label.kind === "head"
          ? "border-accent bg-accent font-semibold text-accent-fg"
          : "border-line-control/70 bg-raised text-fg",
        label.kind === "branch" && lane,
        label.kind === "tag" && "rounded-full bg-sunken",
      )}
    >
      <Icon className="size-3 shrink-0" strokeWidth={label.kind === "head" ? 3 : 2} aria-hidden />
      <span className="truncate">{label.name}</span>
    </span>
  );
}
