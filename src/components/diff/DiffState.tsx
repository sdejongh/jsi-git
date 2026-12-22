import { ArrowRight, Binary, FileCheck2, FileWarning, Package } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { FileDiff } from "@/bindings/FileDiff";
import { Badge } from "../Badge";
import { Button } from "../Button";
import { EmptyState } from "../Feedback";
import { Sha } from "../Text";

/** What to show when there are no lines: why, and what can be done. */
export function DiffState({
  diff,
  actions,
  onLoadLarge,
}: {
  diff: FileDiff;
  /** Buttons that act on the whole file. */
  actions: ReactNode;
  onLoadLarge?: (() => void) | undefined;
}) {
  const { t } = useTranslation("diff");
  const { content, change, oldMode, newMode } = diff;
  switch (content.type) {
    case "binary":
      return (
        <EmptyState
          icon={Binary}
          title={t("state.binary")}
          description={t("state.binaryHelp")}
          guidance={t("state.binaryGuidance")}
          actions={actions}
        />
      );
    case "tooLarge":
      return (
        <EmptyState
          icon={FileWarning}
          title={t("state.tooLarge")}
          description={t("state.tooLargeHelp")}
          actions={
            <>
              {onLoadLarge && (
                <Button size="sm" onClick={onLoadLarge}>
                  {t("state.showAnyway")}
                </Button>
              )}
              {actions}
            </>
          }
        />
      );
    case "submodule": {
      const { oldCommit, newCommit, isDirty } = content;
      const title = !oldCommit ? "submoduleAdded" : !newCommit ? "submoduleRemoved" : "submoduleMoved";
      return (
        <EmptyState
          icon={Package}
          title={t(oldCommit === newCommit ? "state.submoduleDirty" : `state.${title}`)}
          description={
            <>
              {oldCommit !== newCommit && (
                <span className="mb-2 flex items-center justify-center gap-2">
                  {oldCommit && <Sha value={oldCommit} />}
                  {oldCommit && newCommit && (
                    <ArrowRight className="size-3.5" role="img" aria-label={t("becomes")} />
                  )}
                  {newCommit && <Sha value={newCommit} className="text-fg" />}
                </span>
              )}
              {isDirty && <span className="block">{t("state.submoduleDirtyHelp")}</span>}
            </>
          }
          guidance={t("state.submoduleGuidance")}
          actions={actions}
        />
      );
    }
    default: {
      const reason =
        change === "renamed" || change === "copied"
          ? "sameContent"
          : change === "added" || change === "deleted"
            ? "empty"
            : oldMode !== newMode
              ? "modeOnly"
              : "unchanged";
      return (
        <EmptyState
          icon={FileCheck2}
          title={t(`state.${reason}`)}
          description={t(`state.${reason}Help`)}
          actions={actions}
        />
      );
    }
  }
}

const symlinkMode = "120000";
const executableMode = "100755";

/** Changes that are not in the content: name, mode, type. Null when there are none. */
export function describeFacts(diff: FileDiff): { id: string; text: string; values?: object; raw?: string }[] {
  const { change, oldMode, newMode } = diff;
  const facts: ReturnType<typeof describeFacts> = [];
  if (oldMode && newMode && oldMode !== newMode) {
    const raw = `${oldMode} → ${newMode}`;
    if (change === "typeChanged") {
      const text =
        newMode === symlinkMode ? "becameLink" : oldMode === symlinkMode ? "becameFile" : "typeChanged";
      facts.push({ id: "type", text, raw });
    } else {
      facts.push({
        id: "mode",
        text:
          newMode === executableMode ? "executable" : oldMode === executableMode ? "notExecutable" : "mode",
        raw,
      });
    }
  }
  return facts;
}

export function DiffFacts({ diff }: { diff: FileDiff }) {
  const { t } = useTranslation("diff");
  return describeFacts(diff).map(({ id, text, raw }) => (
    <Badge key={id} tone="modified" title={raw}>
      {t(`facts.${text}`)}
      <span className="ml-1.5 hidden font-mono font-normal compact:inline">{raw}</span>
    </Badge>
  ));
}
