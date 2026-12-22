import type { ReactNode } from "react";

/** The list on the left, what it makes on the right. One above the other where there is no room. */
export function PlanLayout({ list, side }: { list: ReactNode; side: ReactNode }) {
  return (
    <div className="@container flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @min-[700px]:flex-row">
        <div className="flex min-h-0 min-w-0 flex-[3] flex-col">{list}</div>
        <aside className="flex min-h-0 flex-[2] flex-col border-line border-t bg-surface @min-[700px]:w-[clamp(280px,36cqw,460px)] @min-[700px]:flex-none @min-[700px]:border-t-0 @min-[700px]:border-l">
          {side}
        </aside>
      </div>
    </div>
  );
}
