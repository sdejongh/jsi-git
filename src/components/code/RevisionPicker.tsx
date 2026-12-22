import { Command } from "cmdk";
import { Check, ChevronDown, GitBranch, GitCommitVertical, HardDrive, Tag } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useBranches, useTags } from "@/ipc/branch";
import type { RepoId } from "@/ipc/types";
import { cn } from "../cn";
import type { IconType } from "../types";

/** How a revision reads: short ref names and short ids. Null is the working tree. */
export function revisionName(revision: string): string {
  if (/^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(revision)) return revision.slice(0, 8);
  return revision.replace(/^refs\/(heads|remotes|tags)\//, "");
}

const shown = 100;

export interface RevisionPickerProps {
  repoId: RepoId;
  /** Null for the working tree. */
  value: string | null;
  onChange: (value: string | null) => void;
  /** Names the choice, such as "Version shown". */
  label: string;
  /** Offers the working tree, which is not a revision for git. */
  worktree?: boolean;
  /** Text when nothing is chosen and the working tree is not offered. */
  placeholder?: string;
  className?: string;
}

/** Chooses a branch, a tag, a commit or the working tree. Anything git understands can be typed. */
export function RevisionPicker({
  repoId,
  value,
  onChange,
  label,
  worktree = false,
  placeholder,
  className,
}: RevisionPickerProps) {
  const { t } = useTranslation("code");
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const current = value !== null ? revisionName(value) : worktree ? t("revision.worktree") : placeholder;
  const choose = (next: string | null) => {
    setOpen(false);
    setTyped("");
    onChange(next);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${current ?? ""}`}
          className={cn(
            "inline-flex h-control-sm min-w-0 items-center gap-1.5 rounded-control border border-line-control bg-raised px-2.5 text-sm hover:bg-hover",
            className,
          )}
        >
          {value === null && worktree ? (
            <HardDrive className="size-icon shrink-0 text-muted" aria-hidden />
          ) : (
            <GitCommitVertical className="size-icon shrink-0 text-muted" aria-hidden />
          )}
          <span className={cn("truncate", value === null && !worktree && "text-subtle")}>{current}</span>
          <ChevronDown className="ml-auto size-3.5 shrink-0 text-subtle" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={label}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 flex w-80 flex-col overflow-hidden rounded-panel border border-line bg-raised shadow-raised"
        >
          <Choices
            repoId={repoId}
            value={value}
            typed={typed}
            onType={setTyped}
            onChoose={choose}
            worktree={worktree}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Choices({
  repoId,
  value,
  typed,
  onType,
  onChoose,
  worktree,
}: {
  repoId: RepoId;
  value: string | null;
  typed: string;
  onType: (text: string) => void;
  onChoose: (value: string | null) => void;
  worktree: boolean;
}) {
  const { t } = useTranslation("code");
  const branches = useBranches(repoId).data ?? [];
  const tags = useTags(repoId).data ?? [];
  const needle = typed.trim().toLocaleLowerCase();
  const matches = (name: string) => name.toLocaleLowerCase().includes(needle);
  const foundBranches = branches.filter((branch) => matches(branch.name)).slice(0, shown);
  const foundTags = tags.filter((tag) => matches(tag.name)).slice(0, shown);

  const item = (key: string, revision: string | null, text: string, Icon: IconType) => (
    <Command.Item
      key={key}
      value={key}
      onSelect={() => onChoose(revision)}
      className="flex min-h-control-sm cursor-default items-center gap-2 rounded-row px-2 text-base data-[selected=true]:bg-selected"
    >
      <Icon className="size-icon shrink-0 text-muted" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {revision === value && <Check className="size-4 text-accent-text" aria-label={t("revision.current")} />}
    </Command.Item>
  );
  const group =
    "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-subtle [&_[cmdk-group-heading]]:text-xs";
  return (
    <Command shouldFilter={false} label={t("revision.search")}>
      <Command.Input
        value={typed}
        onValueChange={onType}
        placeholder={t("revision.search")}
        className="h-control w-full border-line border-b bg-transparent px-3 text-base outline-none placeholder:text-subtle"
      />
      <Command.List className="max-h-72 overflow-y-auto p-1">
        {worktree &&
          matches(t("revision.worktree")) &&
          item("worktree", null, t("revision.worktree"), HardDrive)}
        {matches("head") && item("head", "HEAD", t("revision.head"), GitCommitVertical)}
        {foundBranches.length > 0 && (
          <Command.Group heading={t("revision.branches")} className={group}>
            {foundBranches.map((branch) => item(branch.fullName, branch.fullName, branch.name, GitBranch))}
          </Command.Group>
        )}
        {foundTags.length > 0 && (
          <Command.Group heading={t("revision.tags")} className={group}>
            {foundTags.map((tag) => item(`refs/tags/${tag.name}`, `refs/tags/${tag.name}`, tag.name, Tag))}
          </Command.Group>
        )}
        {typed.trim() !== "" &&
          item("typed", typed.trim(), t("revision.use", { text: typed.trim() }), GitCommitVertical)}
      </Command.List>
    </Command>
  );
}
