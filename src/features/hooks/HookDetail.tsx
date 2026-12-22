import { Play, Trash2, Webhook } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Hook } from "@/bindings/Hook";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  openDialog,
  PanelHeader,
  SkeletonRows,
  Switch,
  TextFileEditor,
} from "@/components";
import type { ViewProps } from "@/extensions";
import { useHookContent, useHooks } from "@/ipc/hooks";
import type { RepoId } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { createHook, removeHook, saveHook, switchHook } from "./actions";
import { canStop, exists, groupOf } from "./model";
import { RunDialog } from "./RunDialog";

export default function HookDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("hooks");
  const { data } = useHooks(repoId);
  const [[selected]] = useViewSelection(repoId, viewId);
  if (!data) return <SkeletonRows />;
  const hook = data.hooks.find(({ name }) => name === selected);
  if (!hook) {
    return (
      <>
        <PanelHeader title={t("title")} />
        <EmptyState icon={Webhook} title={t("choose")} description={t("purpose")} />
      </>
    );
  }
  return <Content key={hook.name} repoId={repoId} hook={hook} />;
}

/** Git runs the interpreter named on the first line. */
const blank = "#!/bin/sh\n";

function Content({ repoId, hook }: { repoId: RepoId; hook: Hook }) {
  const { t } = useTranslation("hooks");
  const { name, state, isSymlink, path } = hook;
  const isMissing = state === "missing";
  const isThere = exists(hook);
  const { data, error, refetch } = useHookContent(repoId, name, !isMissing);
  const saved = isMissing ? blank : data;
  return (
    <>
      <PanelHeader
        title={name}
        meta={isThere ? null : <Badge>{t(`state.${state}`)}</Badge>}
        actions={
          isThere && (
            <>
              <span className="text-muted text-sm" aria-hidden>
                {t(`state.${state}`)}
              </span>
              <Switch
                checked={state === "active"}
                onCheckedChange={(isOn) => void switchHook(repoId, hook, isOn)}
                ariaLabel={t("switch", { name })}
              />
              <IconButton
                size="sm"
                icon={Trash2}
                label={t("remove.action")}
                onClick={() => void removeHook(repoId, hook)}
              />
            </>
          )
        }
      />
      <div className="flex shrink-0 flex-col gap-1 border-line border-b px-pad py-3 text-pretty compact:py-1.5">
        {groupOf(name) && (
          <p>
            {t(`hook.${name}.help`)} {canStop(name) && t("stops")}
          </p>
        )}
        <p className="text-muted text-sm">
          {t(isThere ? "isProgram" : state === "sample" ? "fromSample" : "fromNothing")}
        </p>
        {isSymlink && <p className="text-conflict text-sm">{t("isLink")}</p>}
        <p className="select-text break-all font-mono text-sm text-subtle">{path}</p>
      </div>
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : saved === undefined ? (
        <SkeletonRows count={5} />
      ) : (
        <TextFileEditor
          key={isThere ? "file" : "new"}
          draftKey={`hook:${repoId}:${name}`}
          saved={saved}
          label={t("editor", { name })}
          language="shell"
          isNew={!isThere}
          saveLabel={isThere ? undefined : t("create")}
          onSave={(content) =>
            isThere ? saveHook(repoId, hook, content, saved) : createHook(repoId, hook, content, saved)
          }
        >
          {isThere && (
            <Button
              size="sm"
              icon={Play}
              disabled={state !== "active"}
              title={state === "active" ? undefined : t("run.off")}
              onClick={() => void openDialog(<RunDialog repoId={repoId} name={name} />)}
            >
              {t("run.open")}
            </Button>
          )}
        </TextFileEditor>
      )}
    </>
  );
}
