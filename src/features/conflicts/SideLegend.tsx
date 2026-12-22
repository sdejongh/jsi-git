import { GitBranch, GitCommitHorizontal, PackageCheck } from "lucide-react";
import { cn, type IconType } from "@/components";
import { sideClass } from "./colors";
import type { OperationInfo, Side, SideName } from "./model/sides";
import { sides } from "./model/sides";
import type { NamedSide, SideNames } from "./names";

const iconOf = (name: SideName): IconType => {
  if (name.type === "branch" || name.type === "current") return GitBranch;
  return name.type === "commit" || name.type === "beforeCommit" ? GitCommitHorizontal : PackageCheck;
};

export interface SideTitleProps {
  side: Side;
  info: OperationInfo;
  names: SideNames;
  /** Adds the sentence that says what the side is. */
  withRole?: boolean;
  className?: string;
}

/** The name of a side in its colour, the same wherever it appears. */
export function SideTitle({ side, info, names, withRole, className }: SideTitleProps) {
  const Icon = iconOf(info[side].name);
  const { short, full, role }: NamedSide = names[side];
  return (
    <div
      className={cn("flex min-w-0 items-start gap-2 compact:gap-1.5", className)}
      title={`${full}\n${role}`}
    >
      <Icon className={cn("mt-[0.15em] size-icon shrink-0", sideClass[side].ink)} aria-hidden />
      <div className="min-w-0">
        <div className={cn("truncate font-semibold", sideClass[side].ink)}>{short}</div>
        {withRole && <div className="text-pretty text-muted text-sm">{role}</div>}
      </div>
    </div>
  );
}

/** Says once what the two sides are, above the files. */
export function SideLegend({ info, names }: Pick<SideTitleProps, "info" | "names">) {
  return (
    <div className="flex flex-col gap-1.5 compact:gap-1">
      {sides.map((side) => (
        <SideTitle
          key={side}
          side={side}
          info={info}
          names={names}
          withRole
          className={cn("rounded-control px-2.5 py-1.5 compact:px-2 compact:py-1", sideClass[side].soft)}
        />
      ))}
    </div>
  );
}
