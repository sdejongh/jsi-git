import { ArrowDownToLine, ExternalLink, HardDrive, MoreHorizontal, Plus, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Banner,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  Select,
  SkeletonRows,
  Tabs,
} from "@/components";
import type { ViewProps } from "@/extensions";
import { openUrl } from "@/ipc/app";
import { useLfsFiles, useLfsInfo, useLfsPatterns } from "@/ipc/lfs";
import { useRemotes } from "@/ipc/remote";
import type { RepoId } from "@/ipc/types";
import { install, openPrune, openTrack, openTransfer, pull, uninstall } from "./actions";
import { FilesTab } from "./FilesTab";
import { LocksTab } from "./LocksTab";
import { MigrateTab } from "./MigrateTab";
import { PatternsTab } from "./PatternsTab";

const website = "https://git-lfs.com";

/** Files too large for git, kept beside the history. */
export default function LfsView({ repoId, params }: ViewProps) {
  const { t } = useTranslation("lfs");
  const { data: info, error, refetch, isFetching } = useLfsInfo(repoId);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!info) return <SkeletonRows />;
  if (!info.installed) {
    return (
      <EmptyState
        icon={HardDrive}
        title={t("missing.title")}
        description={
          <>
            {t("what")} <span className="mt-3 block">{t("missing.help")}</span>
          </>
        }
        actions={
          <>
            <Button variant="primary" icon={ExternalLink} onClick={() => void openUrl(website)}>
              {t("missing.website")}
            </Button>
            <Button icon={RotateCw} disabled={isFetching} onClick={() => void refetch()}>
              {t("missing.again")}
            </Button>
          </>
        }
      />
    );
  }
  const tab = typeof params.tab === "string" ? params.tab : "files";
  return (
    <Installed
      key={repoId}
      repoId={repoId}
      asked={tab}
      params={params}
      isReady={info.isConfigured}
      version={info.version}
    />
  );
}

function Installed({
  repoId,
  asked,
  params,
  isReady,
  version,
}: {
  repoId: RepoId;
  asked: string;
  params: ViewProps["params"];
  isReady: boolean;
  version: string | null;
}) {
  const { t } = useTranslation("lfs");
  const [tab, setTab] = useState(asked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when navigate() asks for a tab
  useEffect(() => setTab(asked), [params]);
  const files = useLfsFiles(repoId).data;
  const patterns = useLfsPatterns(repoId).data;
  const remotes = useRemotes(repoId).data ?? [];
  const [chosenRemote, setRemote] = useState("");
  const remote = chosenRemote || null;
  const isUnused = files?.length === 0 && patterns?.length === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-line border-b px-pad py-2">
        {isUnused ? (
          <p className="text-muted">
            {isReady && t("ready", { version: version?.match(/\d+(\.\d+)+/)?.[0] ?? "" })}
          </p>
        ) : (
          <>
            {" "}
            <Button
              size="sm"
              icon={ArrowDownToLine}
              disabled={!isReady || !files?.some(({ isCheckedOut }) => !isCheckedOut)}
              onClick={() => void pull(repoId, remote)}
            >
              {t("pull.open")}
            </Button>
            <Button size="sm" icon={Plus} onClick={() => void openTrack(repoId)}>
              {t("track.open")}
            </Button>
          </>
        )}
        <span className="ml-auto flex items-center gap-2">
          {remotes.length > 1 && (
            <Select
              className="w-44"
              size="sm"
              label={t("remote")}
              value={chosenRemote || "auto"}
              onValueChange={(value) => setRemote(value === "auto" ? "" : value)}
              options={[
                { value: "auto", label: t("remoteOfBranch") },
                ...remotes.map(({ name }) => ({ value: name, label: name })),
              ]}
            />
          )}
          <Menu
            align="end"
            trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
            entries={[
              {
                id: "fetch",
                label: t("fetch.open"),
                onSelect: () => void openTransfer(repoId, "fetch", remote),
              },
              {
                id: "push",
                label: t("push.open"),
                onSelect: () => void openTransfer(repoId, "push", remote),
              },
              { id: "prune", label: t("prune.open"), onSelect: () => void openPrune(repoId) },
              { type: "separator", id: "setup" },
              { id: "installLocal", label: t("install.here"), onSelect: () => void install(repoId, true) },
              { id: "install", label: t("install.everywhere"), onSelect: () => void install(repoId, false) },
              {
                id: "uninstallLocal",
                label: t("uninstall.here"),
                onSelect: () => void uninstall(repoId, true),
              },
              {
                id: "uninstall",
                label: t("uninstall.everywhere"),
                onSelect: () => void uninstall(repoId, false),
              },
            ]}
          />
        </span>
      </div>
      {!isReady && (
        <Banner
          tone="warning"
          title={t("notReady")}
          actions={
            <>
              <Button size="sm" onClick={() => void install(repoId, true)}>
                {t("install.onlyHere")}
              </Button>
              <Button size="sm" variant="primary" onClick={() => void install(repoId, false)}>
                {t("install.submit")}
              </Button>
            </>
          }
        >
          {t("notReadyHelp")}
        </Banner>
      )}
      <Tabs
        label={t("tabs.label")}
        value={tab}
        onValueChange={setTab}
        className="min-h-0 flex-1"
        items={[
          {
            value: "files",
            label: t("tabs.files"),
            content: isUnused ? (
              <EmptyState
                icon={HardDrive}
                title={t("empty")}
                description={t("what")}
                actions={
                  <>
                    <Button variant="primary" icon={Plus} onClick={() => void openTrack(repoId)}>
                      {t("track.open")}
                    </Button>
                    <Button onClick={() => setTab("history")}>{t("migrate.look")}</Button>
                  </>
                }
              />
            ) : (
              <FilesTab repoId={repoId} remote={remote} />
            ),
          },
          {
            value: "patterns",
            label: t("tabs.patterns"),
            content: <PatternsTab repoId={repoId} onMigrate={() => setTab("history")} />,
          },
          { value: "locks", label: t("tabs.locks"), content: <LocksTab repoId={repoId} remote={remote} /> },
          { value: "history", label: t("tabs.history"), content: <MigrateTab repoId={repoId} /> },
        ]}
      />
    </div>
  );
}
