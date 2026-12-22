import { CircleHelp, EllipsisVertical, GitMerge, Pause } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ContinueOptions } from "@/bindings/ContinueOptions";
import {
  Banner,
  Button,
  type ButtonProps,
  IconButton,
  Menu,
  type MenuEntry,
  openDialog,
  Progress,
  Tooltip,
} from "@/components";
import { navigate } from "@/extensions";
import type { RepoSummary } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useWorkspace } from "@/stores/workspace";
import { viewId } from "../actions";
import { useSideNames } from "../names";
import { useResolvedPaths } from "../store";
import { type OperationView, useOperation } from "../useOperation";
import { ContinueDialog } from "./dialogs";
import {
  abortOperation,
  canSkip,
  continueOperation,
  isPendingOperation,
  quitOperation,
  skipCommit,
  takeBackStash,
} from "./run";

/** What each button will do, in the words of the operation in progress. */
type Action = "continue" | "skip" | "abort" | "quit";

/** The merge, rebase, cherry-pick, revert or series of patches in progress, and the ways out of it. */
export function OperationBanner({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation("conflicts");
  const mode = useSettings((state) => state.mode);
  const operation = useOperation(repo.id);
  const names = useSideNames(operation.info);
  const { info, files, rebase, progress, subject } = operation;
  const { situation } = info;
  const [isHelpShown, setHelpShown] = useState(false);
  if (operation.isPending || !isPendingOperation(situation)) return null;

  const isBlocked = (files?.length ?? 0) > 0;
  const hasSkip = canSkip(situation);
  const consequence = (action: Action) =>
    action === "quit" ? t("consequence.quit") : t(`consequence.${action}.${situation}`);
  const actions: Action[] = ["continue", ...(hasSkip ? (["skip"] as const) : []), "abort"];
  const stepText = progress && t("banner.step", { step: progress.step, total: progress.total });

  const withOptions = async () => {
    const options = await openDialog<ContinueOptions>(<ContinueDialog repoId={repo.id} rebase={rebase} />);
    if (options) await continueOperation(repo.id, operation, options);
  };
  const more = (): MenuEntry[] => [
    {
      id: "options",
      label: t("continueWith"),
      disabled: isBlocked || situation === "am",
      onSelect: () => void withOptions(),
    },
    { id: "quit", label: t("quit"), onSelect: () => void quitOperation(repo.id, situation) },
    {
      id: "help",
      label: t("banner.help"),
      checked: isHelpShown,
      onSelect: () => setHelpShown(!isHelpShown),
    },
  ];

  return (
    <div className="border-line border-b">
      <Banner
        tone={isBlocked ? "warning" : "info"}
        icon={isBlocked ? undefined : situation === "merge" ? GitMerge : Pause}
        title={t(`banner.${situation}`, {
          ours: names.ours.short,
          theirs: names.theirs.short,
          branch: info.ours.branch ?? t("name.detached"),
        })}
        actions={
          <>
            <ResolveButton repo={repo} isBlocked={isBlocked} />
            <ActionButton
              hint={consequence("continue")}
              variant={isBlocked ? "secondary" : "primary"}
              onClick={() => void continueOperation(repo.id, operation)}
            >
              {t("continue")}
            </ActionButton>
            {hasSkip && (
              <ActionButton hint={consequence("skip")} onClick={() => void skipCommit(repo.id, situation)}>
                {t(situation === "am" ? "skipPatch" : "skip")}
              </ActionButton>
            )}
            <ActionButton hint={consequence("abort")} onClick={() => void abortOperation(repo.id, situation)}>
              {t("abort")}
            </ActionButton>
            {mode === "guided" && (
              <IconButton
                icon={CircleHelp}
                size="sm"
                label={t("banner.help")}
                pressed={isHelpShown}
                onClick={() => setHelpShown(!isHelpShown)}
              />
            )}
            <Menu
              align="end"
              trigger={
                <IconButton icon={EllipsisVertical} size="sm" label={t("banner.more")} tooltip={false} />
              }
              entries={more}
            />
          </>
        }
      >
        <StateText repo={repo} operation={operation} />
        {stepText && progress && (
          <span className="mt-1 flex items-center gap-2.5 text-muted text-sm compact:mt-0">
            <span className="tabular whitespace-nowrap">{stepText}</span>
            <Progress
              className="max-w-40 shrink"
              value={(progress.step / progress.total) * 100}
              label={stepText}
            />
            {subject && <span className="min-w-0 truncate">{t("name.quoted", { text: subject })}</span>}
          </span>
        )}
      </Banner>
      {isHelpShown && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 bg-surface px-pad py-2.5 text-sm">
          {[...actions, "quit" as const].map((action) => (
            <div key={action} className="contents">
              <dt className="font-semibold">
                {t(action === "skip" && situation === "am" ? "skipPatch" : action)}
              </dt>
              <dd className="text-pretty text-muted">{consequence(action)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function ActionButton({ hint, ...props }: ButtonProps & { hint: string }) {
  return (
    <Tooltip content={hint}>
      <Button size="sm" {...props} />
    </Tooltip>
  );
}

/** Leads to the view, unless it is on screen or the header already offers it, as it does in Guided. */
function ResolveButton({ repo, isBlocked }: { repo: RepoSummary; isBlocked: boolean }) {
  const { t } = useTranslation("conflicts");
  const mode = useSettings((state) => state.mode);
  const isShown = useWorkspace((state) => state.repos[repo.id]?.viewId === viewId);
  if (!isBlocked || isShown || mode === "guided") return null;
  return (
    <Button size="sm" variant="primary" onClick={() => navigate(viewId, {}, repo.id)}>
      {t("resolve")}
    </Button>
  );
}

/** How far the resolution is, or why the operation waits. */
function StateText({ repo, operation }: { repo: RepoSummary; operation: OperationView }): ReactNode {
  const { t } = useTranslation("conflicts");
  const { files, rebase, info } = operation;
  const resolved = useResolvedPaths(repo.id, files);
  if (!files) return null;
  if (files.length > 0) {
    return t("banner.open", { done: resolved.length, count: files.length + resolved.length });
  }
  if (rebase && rebase.reason !== "conflicts") return t(`reason.${rebase.reason}`);
  return t(`ready.${info.situation}`);
}

/** Conflicts without an operation to continue, as after applying a stash. */
export function LooseConflictsBanner({ repo }: { repo: RepoSummary }) {
  if (repo.operation !== null || repo.conflicts === 0) return null;
  return <LooseConflicts repo={repo} />;
}

function LooseConflicts({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation("conflicts");
  const operation = useOperation(repo.id);
  const { situation } = operation.info;
  if (operation.isPending || isPendingOperation(situation)) return null;
  return (
    <Banner
      tone="warning"
      className="border-line border-b"
      title={t(`banner.${situation}`)}
      actions={
        <>
          <ResolveButton repo={repo} isBlocked />
          {situation === "stash" && (
            <ActionButton hint={t("consequence.abort.stash")} onClick={() => void takeBackStash(repo.id)}>
              {t("abort")}
            </ActionButton>
          )}
        </>
      }
    >
      <StateText repo={repo} operation={operation} /> {t(`noContinue.${situation}`)}
    </Banner>
  );
}
