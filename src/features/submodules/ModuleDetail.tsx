import {
  ArrowDownToLine,
  CheckCheck,
  Download,
  ExternalLink,
  GitMerge,
  MoreHorizontal,
  RotateCcw,
  Settings2,
  Split,
  Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Submodule } from "@/bindings/Submodule";
import type { Subtree } from "@/bindings/Subtree";
import {
  Badge,
  Button,
  Explain,
  Fact,
  Facts,
  IconButton,
  Menu,
  PanelHeader,
  RelativeTime,
  Sha,
  SkeletonRows,
} from "@/components";
import { targetMenuEntries, type ViewProps } from "@/extensions";
import { useSubmodules } from "@/ipc/submodule";
import { useSubtreeInstalled, useSubtrees } from "@/ipc/subtree";
import type { RepoId } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { openSettings, openSubmodule, record, resolve, update } from "./actions";
import { isAbsent, parentOf, remarksOf, submoduleKey, subtreeKey } from "./model";
import { useSource } from "./sources";
import { openSubtree } from "./subtreeActions";

export default function ModuleDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("submodules");
  const submodules = useSubmodules(repoId).data;
  const subtrees = useSubtrees(repoId).data;
  const [[key]] = useViewSelection(repoId, viewId);
  if (!submodules || !subtrees) return <SkeletonRows />;
  const submodule = submodules.find((item) => submoduleKey(item.path) === key);
  if (submodule) {
    return (
      <SubmoduleDetail
        key={key}
        repoId={repoId}
        submodule={submodule}
        parent={parentOf(submodules, submodule)}
      />
    );
  }
  const subtree = subtrees.find((item) => subtreeKey(item.prefix) === key);
  if (subtree) return <SubtreeDetail key={key} repoId={repoId} subtree={subtree} />;
  return <PanelHeader title={t("missing")} />;
}

function SubmoduleDetail({
  repoId,
  submodule,
  parent,
}: {
  repoId: RepoId;
  submodule: Submodule;
  parent: Submodule | undefined;
}) {
  const { t } = useTranslation("submodules");
  const { path, url, configuredUrl, branch, recorded, checkedOut, state, incoming } = submodule;
  const remarks = remarksOf(submodule);
  const absent = isAbsent(submodule);
  const isNested = parent !== undefined;
  const differs = state === "differentCommit";
  // Git changes a submodule only from the repository that contains it.
  const main = isNested
    ? null
    : state === "conflicted"
      ? { icon: GitMerge, label: t("resolve"), run: () => resolve(repoId) }
      : absent
        ? { icon: Download, label: t("download"), run: () => update(repoId, [path]) }
        : differs && !submodule.ahead
          ? { icon: RotateCcw, label: t("update.toRecorded"), run: () => update(repoId, [path]) }
          : differs
            ? { icon: CheckCheck, label: t("record.open"), run: () => record(repoId, submodule) }
            : null;
  return (
    <>
      <PanelHeader
        title={t("detail")}
        actions={
          <Menu
            align="end"
            trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
            entries={() => targetMenuEntries("submodule", { repoId, submodule })}
          />
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-line border-b px-pad py-3 compact:py-2">
          <h3 className="select-text break-all font-semibold text-lg">{path}</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {remarks.length === 0 ? (
              <Badge tone="added">{t("state.good")}</Badge>
            ) : (
              remarks.map(({ key, tone, count }) => (
                <Badge key={key} tone={tone}>
                  {t(`state.${key}`, { count: count ?? 0 })}
                </Badge>
              ))
            )}
          </div>
          {remarks.map(({ key, count }) => (
            <p key={key} className="mt-2 text-pretty text-muted">
              {t(`stateHelp.${key}`, { count: count ?? 0 })}
            </p>
          ))}
          {isNested && <p className="mt-2 text-pretty text-muted">{t("nested", { path: parent.path })}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {main && (
              <Button size="sm" variant="primary" icon={main.icon} onClick={() => void main.run()}>
                {main.label}
              </Button>
            )}
            {!isNested && differs && Boolean(submodule.ahead) && (
              <Button size="sm" icon={RotateCcw} onClick={() => void update(repoId, [path])}>
                {t("update.toRecorded")}
              </Button>
            )}
            {!isNested && differs && !submodule.ahead && (
              <Button size="sm" icon={CheckCheck} onClick={() => void record(repoId, submodule)}>
                {t("record.open")}
              </Button>
            )}
            {!isNested && Boolean(incoming) && (
              <Button
                size="sm"
                icon={ArrowDownToLine}
                variant={main ? undefined : "primary"}
                onClick={() => void update(repoId, [path], { init: true, recursive: true, remote: true })}
              >
                {t("update.toLatest")}
              </Button>
            )}
            {!absent && (
              <Button size="sm" icon={ExternalLink} onClick={() => void openSubmodule(repoId, submodule)}>
                {t("open")}
              </Button>
            )}
            {!absent && isNested && (
              <Button size="sm" icon={ExternalLink} onClick={() => void openSubmodule(repoId, parent)}>
                {t("openParent", { path: parent.path })}
              </Button>
            )}
            {!isNested && url !== null && (
              <Button size="sm" icon={Settings2} onClick={() => void openSettings(repoId, submodule)}>
                {t("settings.open")}
              </Button>
            )}
          </div>
          <Explain className="mt-3">{t("tip")}</Explain>
        </div>
        <div className="px-pad py-3">
          <Facts>
            <Fact name={t("url")}>
              <code className="select-text break-all">{url ?? t("noUrl")}</code>
            </Fact>
            {configuredUrl !== null && configuredUrl !== url && (
              <Fact name={t("configuredUrl")}>
                <code className="select-text break-all">{configuredUrl}</code>
              </Fact>
            )}
            <Fact name={t("branch")}>
              {branch ?? <span className="text-muted">{t("defaultBranch")}</span>}
            </Fact>
            {recorded && (
              <Fact name={t("recorded")}>
                <Sha value={recorded} />
              </Fact>
            )}
            {checkedOut && (
              <Fact name={t("checkedOut")}>
                <Sha value={checkedOut} />
              </Fact>
            )}
          </Facts>
        </div>
      </div>
    </>
  );
}

function SubtreeDetail({ repoId, subtree }: { repoId: RepoId; subtree: Subtree }) {
  const { t } = useTranslation("submodules");
  const { prefix, squash, commit, time } = subtree;
  const isInstalled = useSubtreeInstalled(repoId).data;
  const source = useSource(repoId, prefix);
  const form = { prefix, squash, ...source };
  return (
    <>
      <PanelHeader title={t("subtree.detail")} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-line border-b px-pad py-3 compact:py-2">
          <h3 className="select-text break-all font-semibold text-lg">{prefix}</h3>
          <p className="mt-1 text-pretty text-muted">{t("subtree.help")}</p>
          {isInstalled === false ? (
            <p className="mt-3 text-pretty text-conflict">{t("subtree.notInstalled")}</p>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="primary"
                icon={ArrowDownToLine}
                onClick={() => void openSubtree(repoId, "pull", form)}
              >
                {t("subtree.pull.open")}
              </Button>
              <Button size="sm" icon={Upload} onClick={() => void openSubtree(repoId, "push", form)}>
                {t("subtree.push.open")}
              </Button>
              <Button size="sm" icon={Split} onClick={() => void openSubtree(repoId, "split", { prefix })}>
                {t("subtree.split.open")}
              </Button>
              <Button size="sm" icon={GitMerge} onClick={() => void openSubtree(repoId, "merge", form)}>
                {t("subtree.merge.open")}
              </Button>
            </div>
          )}
        </div>
        <div className="px-pad py-3">
          <Facts>
            <Fact name={t("url")}>
              {source ? (
                <code className="select-text break-all">{source.repository}</code>
              ) : (
                <span className="text-muted">{t("subtree.unknownUrl")}</span>
              )}
            </Fact>
            <Fact name={t("subtree.history")}>{t(squash ? "subtree.squashed" : "subtree.full")}</Fact>
            {commit && (
              <Fact name={t("subtree.commit")}>
                <Sha value={commit} />
              </Fact>
            )}
            <Fact name={t("subtree.updated")}>
              <RelativeTime value={time * 1000} />
            </Fact>
          </Facts>
        </div>
      </div>
    </>
  );
}
