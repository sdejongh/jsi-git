import { ArchiveRestore, GitBranchPlus, MoreHorizontal, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Checkbox,
  ErrorState,
  Explain,
  IconButton,
  Menu,
  PanelHeader,
  RelativeTime,
  SkeletonRows,
} from "@/components";
import { type ListedFile, RevisionFiles } from "@/components/files";
import { openCommit } from "@/components/refs";
import { targetMenuEntries, type ViewProps } from "@/extensions";
import { useStashes } from "@/ipc/branch";
import { useStash } from "@/ipc/stash";
import type { RepoId, StashEntry } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { apply, applyFiles, openBranch } from "./actions";
import { filesOf, titleOf } from "./model";

export default function StashDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("stash");
  const { data: stashes } = useStashes(repoId);
  const [[oid]] = useViewSelection(repoId, viewId);
  if (!stashes) return <SkeletonRows />;
  const stash = stashes.find((item) => item.oid === oid);
  if (!stash) return <PanelHeader title={t("gone")} />;
  return <Detail key={stash.oid} repoId={repoId} stash={stash} />;
}

const nothing: ReadonlySet<string> = new Set();

function Detail({ repoId, stash }: { repoId: RepoId; stash: StashEntry }) {
  const { t } = useTranslation("stash");
  const { data, error, refetch } = useStash(repoId, stash);
  const [chosen, setChosen] = useState(nothing);
  const [restoreIndex, setRestoreIndex] = useState(false);
  const files = useMemo(() => (data ? filesOf(data) : []), [data]);
  const listed = useMemo(
    () =>
      files.map(
        ({ file, part, source, from }): ListedFile => ({
          file,
          sha: source,
          target:
            from === null ? { type: "commit", revision: source } : { type: "revisions", from, to: source },
          note: part === "tracked" ? undefined : t(`part.${part}`),
        }),
      ),
    [files, t],
  );
  const { text, isAutomatic } = titleOf(stash);
  const options = { restoreIndex };
  const canRestore = files.some(({ file }) => chosen.has(file.path) && file.change !== "deleted");
  return (
    <>
      <PanelHeader
        title={t("detail")}
        actions={
          <Menu
            align="end"
            trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
            entries={() => targetMenuEntries("stash", { repoId, stash })}
          />
        }
      />
      <div className="shrink-0 border-line border-b px-pad py-3 compact:py-2">
        <h3 className="select-text text-pretty font-semibold text-lg">{text}</h3>
        <p className="mt-0.5 text-muted text-sm">
          {isAutomatic && `${t("automatic")} `}
          {stash.branch ? t("madeOn", { name: stash.branch }) : t("madeDetached")},{" "}
          <RelativeTime value={stash.time * 1000} />,{" "}
          <button
            type="button"
            className="font-mono hover:underline"
            title={t("showBase")}
            onClick={() => openCommit(repoId, stash.base)}
          >
            {stash.base.slice(0, 8)}
          </button>
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            icon={ArchiveRestore}
            onClick={() => void apply(repoId, stash, options)}
          >
            {t("apply.action")}
          </Button>
          <Button
            size="sm"
            icon={Undo2}
            title={t("apply.popHelp")}
            onClick={() => void apply(repoId, stash, { ...options, drop: true })}
          >
            {t("apply.pop")}
          </Button>
          <Button size="sm" icon={GitBranchPlus} onClick={() => void openBranch(repoId, stash)}>
            {t("branch.open")}
          </Button>
        </div>
        {data && data.staged.length > 0 && (
          <Checkbox
            className="mt-3"
            checked={restoreIndex}
            onCheckedChange={setRestoreIndex}
            label={t("apply.index")}
            help={t("apply.indexHelp")}
          />
        )}
        <Explain tipId="stash.detail" className="mt-3">
          {t("tip")}
        </Explain>
      </div>
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data ? (
        <SkeletonRows />
      ) : (
        <RevisionFiles repoId={repoId} files={listed} checked={chosen} onCheckedChange={setChosen} />
      )}
      {chosen.size > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-line border-t bg-sunken px-pad py-2">
          <p className="min-w-0 flex-1 basis-52 text-pretty text-muted text-sm">
            {canRestore ? t("files.help") : t("files.deleted")}
          </p>
          <Button size="sm" onClick={() => setChosen(nothing)}>
            {t("components:cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canRestore}
            onClick={() => {
              setChosen(nothing);
              void applyFiles(repoId, files, chosen);
            }}
          >
            {t("files.apply", { count: chosen.size })}
          </Button>
        </div>
      )}
    </>
  );
}
