import { Archive, Check, ChevronRight, Cloud, GitBranch, type LucideIcon, Tag } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import { laneIndexOf } from "@/components/Avatar";
import { formatCommand } from "@/components/CommandPreview";
import { cn } from "@/components/cn";
import { navigate, runOperation } from "@/extensions/actions";
import { useDragSource, useDropTarget } from "@/extensions/dnd";
import { TargetMenu } from "@/extensions/targets";
import { switchBranch, useBranches, useStashes, useTags } from "@/ipc/branch";
import type { Branch, RepoId, RepoSummary } from "@/ipc/types";
import { useWorkspace } from "@/stores/workspace";
import { laneText } from "../lanes";

/** Visual mode: branches, remotes, stashes and tags stay visible beside the graph. */
export function RefTree({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation("shell");
  const branches = useBranches(repo.id).data ?? [];
  const tags = useTags(repo.id).data ?? [];
  const stashes = useStashes(repo.id).data ?? [];
  const local = branches.filter((branch) => branch.remote === null);
  const remote = branches.filter((branch) => branch.remote !== null);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto border-chrome-line border-t px-2 py-2">
      <Section id="local" icon={GitBranch} title={t("refs.local")} count={local.length} viewId="branches">
        {local.map((branch) => (
          <BranchRow key={branch.fullName} repoId={repo.id} branch={branch} />
        ))}
      </Section>
      <Section id="remote" icon={Cloud} title={t("refs.remote")} count={remote.length} viewId="branches">
        {remote.map((branch) => (
          <BranchRow key={branch.fullName} repoId={repo.id} branch={branch} />
        ))}
      </Section>
      <Section id="stashes" icon={Archive} title={t("refs.stashes")} count={stashes.length} viewId="stashes">
        {stashes.map((stash) => (
          <TargetMenu key={stash.sha} type="stash" target={{ repoId: repo.id, stash }}>
            <Row onClick={() => navigate("stashes", { sha: stash.sha })}>
              <span className="truncate">{stash.message}</span>
            </Row>
          </TargetMenu>
        ))}
      </Section>
      <Section id="tags" icon={Tag} title={t("refs.tags")} count={tags.length} viewId="tags">
        {tags.map((tag) => (
          <TargetMenu key={tag.name} type="tag" target={{ repoId: repo.id, tag }}>
            <Row onClick={() => navigate("tags", { name: tag.name })}>
              <span className="truncate">{tag.name}</span>
            </Row>
          </TargetMenu>
        ))}
      </Section>
    </div>
  );
}

interface SectionProps {
  id: string;
  icon: LucideIcon;
  title: string;
  count: number;
  viewId: string;
  children: ReactNode;
}

function Section({ id, icon: Icon, title, count, viewId, children }: SectionProps) {
  const { t } = useTranslation("shell");
  const key = `refs.${id}`;
  const collapsed = useWorkspace((state) => state.collapsedSections.includes(key));
  const toggleSection = useWorkspace((state) => state.toggleSection);
  return (
    <section className="mb-1.5">
      <h3 className="group flex h-7 items-center text-chrome-muted text-sm">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => toggleSection(key)}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-control px-1.5 text-left hover:text-chrome-fg"
        >
          <ChevronRight
            className={cn("size-3.5 transition-transform", !collapsed && "rotate-90")}
            aria-hidden
          />
          <Icon className="size-3.5" aria-hidden />
          <span className="truncate font-medium">{title}</span>
          <span className="tabular ml-0.5 opacity-80">{count}</span>
        </button>
        <button
          type="button"
          onClick={() => navigate(viewId)}
          className="rounded-control px-2 py-0.5 text-xs opacity-0 hover:bg-chrome-hover hover:text-chrome-fg focus-visible:opacity-100 group-hover:opacity-100"
        >
          {t("refs.manage")}
        </button>
      </h3>
      {!collapsed && <div>{children}</div>}
    </section>
  );
}

const rowClass =
  "flex h-7 w-full items-center gap-2 rounded-control pr-1.5 pl-[25px] text-left text-chrome-muted text-sm hover:bg-chrome-hover hover:text-chrome-fg";

function Row({ children, onClick, ...rest }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" {...rest} onClick={onClick} className={rowClass}>
      {children}
    </button>
  );
}

function BranchRow({ repoId, branch }: { repoId: RepoId; branch: Branch }) {
  const { t } = useTranslation("shell");
  const target = { repoId, branch };
  const color = laneText[laneIndexOf(branch.name.replace(/^origin\//, ""))];
  const preview = (
    <>
      <GitBranch className={cn("size-icon", color)} aria-hidden />
      {branch.name}
    </>
  );
  const drag = useDragSource("branch", target, { id: branch.fullName, preview });
  const drop = useDropTarget("branch", target, { id: branch.fullName });
  const checkout = () =>
    runOperation({
      repoId,
      title: t("branch.switching", { name: branch.name }),
      command: formatCommand("switch", branch.name),
      run: () => switchBranch(repoId, branch.name),
      success: t("branch.switched", { name: branch.name }),
    });
  return (
    <TargetMenu type="branch" target={target}>
      <button
        type="button"
        ref={drop.ref as Ref<HTMLButtonElement>}
        aria-current={branch.current || undefined}
        title={t("refs.switchHint", { name: branch.name })}
        onDoubleClick={() => !branch.current && branch.remote === null && void checkout()}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !branch.current && branch.remote === null) void checkout();
        }}
        className={cn(
          rowClass,
          "aria-[current=true]:font-semibold aria-[current=true]:text-chrome-fg",
          drop.accepts && "outline-1 outline-chrome-muted/50 outline-dashed -outline-offset-1",
          drop.over && "bg-chrome-active text-chrome-fg outline-2 outline-focus outline-solid",
          drag.dragging && "opacity-50",
        )}
      >
        <span {...drag.props} className="flex min-w-0 flex-1 items-center gap-2">
          {branch.current ? (
            <Check className="size-3.5 shrink-0" strokeWidth={3} aria-label={t("branch.current")} />
          ) : (
            <span
              className={cn(
                "mx-[3px] size-2 shrink-0 rounded-full bg-[color-mix(in_oklch,currentColor_62%,var(--chrome-fg))]",
                color,
              )}
              aria-hidden
            />
          )}
          <span className="truncate">{branch.name}</span>
        </span>
        {branch.behind > 0 && <span className="tabular text-xs">↓{branch.behind}</span>}
        {branch.ahead > 0 && <span className="tabular text-xs">↑{branch.ahead}</span>}
      </button>
    </TargetMenu>
  );
}
