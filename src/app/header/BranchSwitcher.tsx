import { Command } from "cmdk";
import { Check, ChevronDown, Cloud, GitBranch, GitCommitHorizontal, Plus } from "lucide-react";
import { Popover } from "radix-ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/components/cn";
import { SkeletonRows } from "@/components/Feedback";
import { nameProblem, suggestName } from "@/components/refs/names";
import { RelativeTime } from "@/components/Text";
import { hasCommand, runCommand } from "@/extensions/actions";
import { switchTo, switchToBranch } from "@/extensions/checkout";
import { useBranches } from "@/ipc/branch";
import type { Branch, Repository } from "@/ipc/types";
import { matchText } from "../palette/match";

/** The name of the branch, or the commit when HEAD is detached. */
export function headLabel(repo: Repository, detached: string): string {
  if (!repo.loaded) return "…";
  // Git detaches HEAD during a rebase: the branch being moved says more.
  return repo.branch ?? repo.operation?.branch ?? `${detached} ${repo.headSha?.slice(0, 8) ?? ""}`.trim();
}

/** A button that opens a searchable list of branches. `children` replaces the content of the button. */
export function BranchSwitcher({
  repo,
  className,
  children,
}: {
  repo: Repository;
  className?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation("shell");
  const [open, setOpen] = useState(false);
  const Icon = repo.branch === null ? GitCommitHorizontal : GitBranch;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={t("branch.switchFrom", { name: headLabel(repo, t("branch.detached")) })}
        className={cn("group flex min-w-0 items-center gap-2 rounded-control", className)}
      >
        {children ?? (
          <>
            <Icon className="size-icon shrink-0" aria-hidden />
            <span className="truncate font-medium">{headLabel(repo, t("branch.detached"))}</span>
          </>
        )}
        <ChevronDown
          className="size-3.5 shrink-0 opacity-70 transition-transform group-data-[state=open]:rotate-180"
          aria-hidden
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 w-[380px] animate-[pop-in_130ms_ease-out] overflow-hidden rounded-panel border border-line bg-raised text-fg shadow-raised outline-none"
        >
          <BranchList repo={repo} onDone={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const itemClass =
  "flex min-h-row items-center gap-2.5 rounded-row px-2.5 py-1 data-[selected=true]:bg-selected compact:gap-2";

function BranchList({ repo, onDone }: { repo: Repository; onDone: () => void }) {
  const { t } = useTranslation("shell");
  const { data: branches, isPending } = useBranches(repo.id);
  const [search, setSearch] = useState("");
  const checkout = (branch: Branch) => {
    onDone();
    if (!branch.current) void switchToBranch(repo.id, branch, branches ?? []);
  };
  const local = branches?.filter((branch) => branch.remote === null) ?? [];
  // Only remote branches that have no local counterpart are worth offering here.
  const remote =
    branches?.filter(
      (branch) =>
        branch.remote !== null &&
        !local.some(({ name, upstream }) => upstream === branch.name || name === branch.shortName),
    ) ?? [];
  const remotes = new Set(branches?.map((branch) => branch.remote).filter(Boolean)).size;
  const item = (branch: Branch, label = branch.name) => (
    <Command.Item
      key={branch.fullName}
      value={branch.fullName}
      keywords={[branch.name]}
      onSelect={() => checkout(branch)}
      className={itemClass}
    >
      {branch.current ? (
        <Check className="size-icon shrink-0 text-accent-text" aria-label={t("branch.current")} />
      ) : branch.remote ? (
        <Cloud className="size-icon shrink-0 text-subtle" aria-hidden />
      ) : (
        <GitBranch className="size-icon shrink-0 text-subtle" aria-hidden />
      )}
      <span className={cn("min-w-0 flex-1 truncate", branch.current && "font-semibold")}>{label}</span>
      <RelativeTime value={branch.tip.time * 1000} short className="text-sm text-subtle" />
    </Command.Item>
  );
  // A name that is free can be used at once: the entry comes last, and Enter takes it when nothing matches.
  const typed = suggestName(search.trim());
  const isKnown = branches?.some((branch) => branch.name === typed || branch.shortName === typed);
  const canCreate =
    typed !== "" &&
    branches !== undefined &&
    repo.headSha !== null &&
    !isKnown &&
    nameProblem(
      typed,
      local.map((branch) => branch.name),
    ) === null;
  const create = () => {
    onDone();
    void switchTo(repo.id, { type: "newBranch", name: typed, start: "HEAD" }, typed);
  };
  const start = repo.branch ?? t("branch.commit", { hash: repo.headSha?.slice(0, 8) ?? "" });
  return (
    <Command
      label={t("branch.switch")}
      filter={(value, search, keywords) => matchText([value, ...(keywords ?? [])], search)}
    >
      <Command.Input
        autoFocus
        value={search}
        onValueChange={setSearch}
        placeholder={t("branch.search")}
        className="h-control-lg w-full border-line border-b bg-transparent px-4 outline-none placeholder:text-subtle"
      />
      <Command.List className="max-h-[min(400px,60vh)] overflow-y-auto p-1.5 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-sm [&_[cmdk-group-heading]]:text-subtle">
        {isPending && <SkeletonRows count={5} />}
        {!canCreate && (
          <Command.Empty className="px-3 py-8 text-center text-muted">
            {!isPending && t("branch.none")}
          </Command.Empty>
        )}
        <Command.Group heading={t("refs.local")}>{local.map((branch) => item(branch))}</Command.Group>
        {remote.length > 0 && (
          <Command.Group heading={t("branch.remoteOnly")}>
            {remote.map((branch) => item(branch, remotes > 1 ? branch.name : branch.shortName))}
          </Command.Group>
        )}
        {canCreate && (
          <Command.Item forceMount value="+" onSelect={create} className={itemClass}>
            <Plus className="size-icon shrink-0 text-accent-text" aria-hidden />
            <span className="wrap-anywhere min-w-0 flex-1">{t("branch.createNamed", { name: typed })}</span>
          </Command.Item>
        )}
      </Command.List>
      {hasCommand("branch.create") && (
        <div className="border-line border-t p-1.5">
          <button
            type="button"
            onClick={() => {
              onDone();
              void runCommand("branch.create");
            }}
            className={cn(itemClass, "w-full text-left font-medium hover:bg-hover")}
          >
            <Plus className="size-icon shrink-0 text-accent-text" aria-hidden />
            <span className="wrap-anywhere min-w-0">{t("branch.create", { name: start })}</span>
          </button>
        </div>
      )}
    </Command>
  );
}
