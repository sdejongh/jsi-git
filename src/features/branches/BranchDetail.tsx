import {
  ArrowRight,
  Check,
  CloudOff,
  Copy,
  FastForward,
  GitMerge,
  Layers,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Avatar,
  Badge,
  Button,
  IconButton,
  Menu,
  PanelHeader,
  RelativeTime,
  Select,
  SkeletonRows,
  Textarea,
} from "@/components";
import { openCommit } from "@/components/refs";
import { runCommand, runOperation, targetMenuEntries, type ViewProps } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { setBranchDescription, useBranchDescription, useBranches, useMergedBranches } from "@/ipc/branch";
import type { Branch, RepoId } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { deleteSelection, fastForward, goTo, openUpstream } from "./actions";
import { Comparison } from "./Comparison";
import { canFastForward, mainBranch } from "./model";

export default function BranchDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("branches");
  const { data: branches } = useBranches(repoId);
  const [selected] = useViewSelection(repoId, viewId);
  if (!branches) return <SkeletonRows />;
  const chosen = branches.filter((branch) => selected.includes(branch.fullName));
  const [first, second] = chosen;
  if (!first) return <PanelHeader title={t("gone")} />;
  if (second && chosen.length === 2) return <Pair repoId={repoId} left={first} right={second} />;
  if (second) return <Several repoId={repoId} branches={chosen} />;
  return <One key={first.fullName} repoId={repoId} branch={first} branches={branches} />;
}

function Pair({ repoId, left, right }: { repoId: RepoId; left: Branch; right: Branch }) {
  const { t } = useTranslation("branches");
  return (
    <>
      <PanelHeader
        title={t("compare.title")}
        actions={<Actions repoId={repoId} branches={[left, right]} />}
      />
      <Comparison
        repoId={repoId}
        base={{ name: left.name, revision: left.fullName }}
        head={{ name: right.name, revision: right.fullName }}
      />
    </>
  );
}

function Several({ repoId, branches }: { repoId: RepoId; branches: Branch[] }) {
  const { t } = useTranslation("branches");
  return (
    <>
      <PanelHeader
        title={t("several", { count: branches.length })}
        actions={<Actions repoId={repoId} branches={branches} />}
      />
      <ul className="min-h-0 flex-1 overflow-y-auto p-pad">
        {branches.map((branch) => (
          <li key={branch.fullName} className="border-line border-b py-2 compact:py-1">
            <p className="break-all font-medium">{branch.name}</p>
            <p className="truncate text-muted text-sm">{branch.tip.subject}</p>
          </li>
        ))}
      </ul>
      <div className="flex shrink-0 justify-end border-line border-t p-pad">
        <Button variant="danger-ghost" icon={Trash2} onClick={() => void deleteSelection(repoId, branches)}>
          {t("delete.confirm", { count: branches.length })}
        </Button>
      </div>
    </>
  );
}

function Actions({ repoId, branches }: { repoId: RepoId; branches: Branch[] }) {
  const { t } = useTranslation("branches");
  const [only] = branches;
  return (
    <Menu
      align="end"
      trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
      entries={() =>
        branches.length === 1 && only
          ? targetMenuEntries("branch", { repoId, branch: only })
          : targetMenuEntries("branches", { repoId, branches })
      }
    />
  );
}

function One({ repoId, branch, branches }: { repoId: RepoId; branch: Branch; branches: Branch[] }) {
  const { t } = useTranslation("branches");
  const main = mainBranch(branches);
  const merged = useMergedBranches(repoId, main?.fullName ?? null).data;
  const isMain = branch.shortName === main?.shortName;
  const upstream = branches.find((other) => other.name === branch.upstream);
  // A branch is measured against the main one, and the main one against its upstream.
  const [baseName, setBase] = useState((isMain ? upstream : main)?.fullName ?? main?.fullName ?? "");
  const base = branches.find((other) => other.fullName === baseName);
  return (
    <>
      <PanelHeader
        title={t("detail")}
        meta={
          branch.current && (
            <Badge tone="accent" icon={Check}>
              {t("state.current")}
            </Badge>
          )
        }
        actions={<Actions repoId={repoId} branches={[branch]} />}
      />
      <div className="@container max-h-[52%] shrink-0 overflow-y-auto border-line border-b px-pad py-3 compact:py-2">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <h3 className="flex min-w-0 flex-1 basis-40 items-center gap-1 font-semibold text-lg">
            <span className="select-text break-all">{branch.name}</span>
            <IconButton
              icon={Copy}
              size="sm"
              label={t("menu.copyName")}
              onClick={() => void copyText(branch.name)}
            />
          </h3>
          {!branch.current && (
            <Button variant="primary" size="sm" icon={ArrowRight} onClick={() => void goTo(repoId, branch)}>
              {branch.remote ? t("switchRemote") : t("switch")}
            </Button>
          )}
        </div>
        <button
          type="button"
          onClick={() => openCommit(repoId, branch.sha)}
          title={t("showCommit")}
          className="mt-2 flex w-full min-w-0 items-center gap-2.5 rounded-control border border-line bg-raised px-2.5 py-1.5 text-left hover:bg-hover"
        >
          <Avatar name={branch.tip.authorName} size={24} />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{branch.tip.subject}</span>
            <span className="block truncate text-muted text-sm">
              {branch.tip.authorName}, <RelativeTime value={branch.tip.time * 1000} />
            </span>
          </span>
          <code className="shrink-0 text-subtle text-xs">{branch.sha.slice(0, 8)}</code>
        </button>
        <dl className="mt-3 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5 text-sm">
          {branch.remote === null && (
            <Fact name={t("upstream.label")}>
              <Sync repoId={repoId} branch={branch} />
            </Fact>
          )}
          {!isMain && merged && main && (
            <Fact name={t("state.label")}>
              {merged.includes(branch.fullName) ? (
                <span className="flex items-center gap-1.5">
                  <GitMerge className="size-3.5 text-added" aria-hidden />
                  {t("state.mergedInto", { name: main.name })}
                </span>
              ) : (
                <span className="text-muted">{t("state.notMerged", { name: main.name })}</span>
              )}
            </Fact>
          )}
          {branch.isDefault && (
            <Fact name={t("state.label")}>{t("state.default", { remote: branch.remote })}</Fact>
          )}
          {branch.worktree && !branch.current && (
            <Fact name={t("state.worktreeLabel")}>
              <Layers className="size-3.5 shrink-0 text-subtle" aria-hidden />
              <span className="select-text break-all font-mono">{branch.worktree}</span>
            </Fact>
          )}
        </dl>
        {branch.remote === null && <Description repoId={repoId} name={branch.name} />}
      </div>
      <div className="flex shrink-0 items-center gap-2 px-pad pt-2 text-muted text-sm">
        <span className="shrink-0">{t("compare.with")}</span>
        <Select
          size="sm"
          label={t("compare.with")}
          className="min-w-0 max-w-72 flex-1"
          value={baseName}
          onValueChange={setBase}
          options={branches
            .filter((other) => other.fullName !== branch.fullName)
            .map((other) => ({ value: other.fullName, label: other.name }))}
        />
      </div>
      {base && base.fullName !== branch.fullName && (
        <Comparison
          repoId={repoId}
          base={{ name: base.name, revision: base.fullName }}
          head={{ name: branch.name, revision: branch.fullName }}
        />
      )}
    </>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-subtle">{name}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">{children}</dd>
    </>
  );
}

/** Where the branch is compared with the one it follows, and the button that brings it up to date. */
function Sync({ repoId, branch }: { repoId: RepoId; branch: Branch }) {
  const { t } = useTranslation("branches");
  const { upstream, upstreamGone, ahead, behind } = branch;
  const change = (
    <Button size="sm" variant="ghost" className="-my-1" onClick={() => void openUpstream(repoId, branch)}>
      {upstream ? t("upstream.change") : t("upstream.choose")}
    </Button>
  );
  if (!upstream) {
    return (
      <>
        <span className="text-muted">{t("upstream.none")}</span>
        {change}
      </>
    );
  }
  if (upstreamGone) {
    return (
      <>
        <CloudOff className="size-3.5 text-modified" aria-hidden />
        <span>{t("upstream.gone", { name: upstream })}</span>
        {change}
      </>
    );
  }
  return (
    <>
      <span className="break-all">{upstream}</span>
      <span className="text-muted">
        {ahead === 0 && behind === 0
          ? t("position.same")
          : [
              ahead > 0 && t("position.ahead", { count: ahead }),
              behind > 0 && t("position.behind", { count: behind }),
            ]
              .filter(Boolean)
              .join(", ")}
      </span>
      {canFastForward(branch) && (
        <Button size="sm" icon={FastForward} onClick={() => void fastForward(repoId, [branch])}>
          {t("forward.action")}
        </Button>
      )}
      {branch.current && behind > 0 && (
        <Button size="sm" icon={FastForward} onClick={() => void runCommand("shell.pull")}>
          {t("position.pull")}
        </Button>
      )}
      {change}
    </>
  );
}

/** `branch.<name>.description`, which git also puts in cover letters. */
function Description({ repoId, name }: { repoId: RepoId; name: string }) {
  const { t } = useTranslation("branches");
  const { data: saved } = useBranchDescription(repoId, name);
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <div className="mt-2 flex items-start gap-1">
        {saved && (
          <p className="min-w-0 flex-1 select-text whitespace-pre-wrap text-pretty py-1 text-muted">
            {saved}
          </p>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={Pencil}
          className={saved ? undefined : "-ml-2.5"}
          onClick={() => setDraft(saved ?? "")}
        >
          {saved ? t("description.edit") : t("description.add")}
        </Button>
      </div>
    );
  }
  const save = async () => {
    const text = draft.trim();
    setDraft(null);
    if (text === (saved ?? "")) return;
    await runOperation({
      repoId,
      title: t("description.saving", { name }),
      run: () => setBranchDescription(repoId, name, text === "" ? null : text),
      refresh: ["config"],
    });
  };
  return (
    <div className="mt-2 flex flex-col gap-2">
      <Textarea
        autoFocus
        aria-label={t("description.label")}
        placeholder={t("description.placeholder")}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) void save();
          if (event.key === "Escape") {
            event.preventDefault();
            setDraft(null);
          }
        }}
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={() => setDraft(null)}>
          {t("components:cancel")}
        </Button>
        <Button size="sm" variant="primary" onClick={() => void save()}>
          {t("description.save")}
        </Button>
      </div>
    </div>
  );
}
