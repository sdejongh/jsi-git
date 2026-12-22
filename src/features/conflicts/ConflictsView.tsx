import { CircleCheckBig, FileCheck2, PartyPopper } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { RepoPath } from "@/bindings/RepoPath";
import {
  Button,
  EmptyState,
  ErrorState,
  FilePath,
  Pane,
  PaneGroup,
  PanelHeader,
  PaneSeparator,
  SkeletonRows,
} from "@/components";
import { navigate, type ViewProps } from "@/extensions";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useViewSelection } from "@/stores/workspace";
import { restore } from "./actions";
import { continueOperation, isPendingOperation } from "./banner/run";
import { sideColors } from "./colors";
import { runEditorKey } from "./editor/shortcuts";
import { FileList } from "./FileList";
import { FileResolver } from "./FileResolver";
import { displayPath } from "./model/paths";
import { useSideNames } from "./names";
import { getActiveEditor, useResolvedPaths } from "./store";
import { type OperationView, useOperation } from "./useOperation";

const listSizes = {
  guided: { defaultSize: 300, minSize: 220 },
  compact: { defaultSize: 230, minSize: 160 },
  visual: { defaultSize: 270, minSize: 200 },
};

/** The files in conflict, and the one being resolved. */
export default function ConflictsView({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("conflicts");
  const mode = useSettings((state) => state.mode);
  const operation = useOperation(repoId);
  const { files, info, step } = operation;
  const names = useSideNames(info);
  const resolved = useResolvedPaths(repoId, files);
  const [[chosen]] = useViewSelection(repoId, viewId);

  if (operation.error) return <ErrorState error={operation.error} onRetry={operation.retry} />;
  if (operation.isPending || !files) return <SkeletonRows />;
  if (files.length === 0 && resolved.length === 0 && !isPendingOperation(info.situation)) {
    return <NoConflict />;
  }

  const file = files.find((item) => item.path === chosen);
  const isResolvedShown = !file && chosen !== undefined && resolved.includes(chosen);
  // Nothing chosen, or a file that is gone: go on with the first one that is left.
  const shown = file ?? (isResolvedShown ? undefined : files[0]);

  // Before the button that has the focus: Alt+Down would open its menu instead of going to the next conflict.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const editor = getActiveEditor(repoId);
    if (!editor || !event.currentTarget.contains(target) || target.closest(".cm-editor")) return;
    if (!runEditorKey(event.nativeEvent, editor)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div className="flex min-h-0 flex-1" style={sideColors(mode)} onKeyDownCapture={onKeyDown}>
      <PaneGroup id={`${mode}.conflicts`} className="min-h-0 flex-1">
        <Pane id="files" {...listSizes[mode]} maxSize="45%" groupResizeBehavior="preserve-pixel-size">
          <FileList
            repoId={repoId}
            files={files}
            resolved={resolved}
            selected={shown?.path ?? (isResolvedShown ? chosen : null)}
            info={info}
            names={names}
          />
        </Pane>
        <PaneSeparator label={t("resize")} />
        <Pane id="file" minSize={320} className="bg-canvas">
          {shown ? (
            <FileResolver
              key={shown.path}
              repoId={repoId}
              file={shown}
              files={files}
              info={info}
              names={names}
              step={step}
            />
          ) : isResolvedShown ? (
            <ResolvedFile repoId={repoId} path={chosen} />
          ) : (
            <AllResolved repoId={repoId} operation={operation} />
          )}
        </Pane>
      </PaneGroup>
    </div>
  );
}

function NoConflict() {
  const { t } = useTranslation("conflicts");
  return (
    <EmptyState
      icon={CircleCheckBig}
      title={t("none.title")}
      description={t("none.help")}
      actions={<Button onClick={() => navigate("changes")}>{t("none.changes")}</Button>}
    />
  );
}

function ResolvedFile({ repoId, path }: { repoId: RepoId; path: RepoPath }) {
  const { t } = useTranslation("conflicts");
  return (
    <>
      <PanelHeader title={<FilePath path={displayPath(path)} />} />
      <EmptyState
        icon={FileCheck2}
        title={t("resolved.title")}
        description={t("resolved.help")}
        actions={<Button onClick={() => void restore(repoId, [path])}>{t("resolved.reopen")}</Button>}
      />
    </>
  );
}

/** The end: says what is left to do, with the button that does it. */
function AllResolved({ repoId, operation }: { repoId: RepoId; operation: OperationView }) {
  const { t } = useTranslation("conflicts");
  const { situation } = operation.info;
  const isPending = isPendingOperation(situation);
  return (
    <EmptyState
      icon={PartyPopper}
      title={t("allResolved.title")}
      description={isPending ? t(`ready.${situation}`) : t(`allResolved.${situation}`)}
      guidance={isPending ? t("allResolved.help") : undefined}
      actions={
        isPending ? (
          <Button variant="primary" size="lg" onClick={() => void continueOperation(repoId, operation)}>
            {t("continue")}
          </Button>
        ) : (
          <Button variant="primary" onClick={() => navigate("changes")}>
            {t("none.changes")}
          </Button>
        )
      }
    />
  );
}
