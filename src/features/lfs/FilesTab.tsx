import { CircleDashed, CloudDownload, Copy, FileBox, Lock } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LfsFile } from "@/bindings/LfsFile";
import {
  Badge,
  EmptyState,
  ErrorState,
  FilePath,
  SearchInput,
  SkeletonRows,
  VirtualList,
} from "@/components";
import { formatBytes } from "@/components/diff/images";
import { copyText } from "@/extensions/clipboard";
import { useLfsChanges, useLfsFiles } from "@/ipc/lfs";
import type { RepoId } from "@/ipc/types";
import { lock } from "./actions";
import { stateOf } from "./model";

const keyOf = (file: LfsFile) => file.path;

export function FilesTab({ repoId, remote }: { repoId: RepoId; remote: string | null }) {
  const { t, i18n } = useTranslation("lfs");
  const { data: files, error, refetch } = useLfsFiles(repoId);
  const changes = useLfsChanges(repoId).data;
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const changed = useMemo(() => new Set(changes?.map(({ path }) => path)), [changes]);
  const shown = useMemo(() => {
    const wanted = text.trim().toLowerCase();
    return (files ?? []).filter(({ path }) => path.toLowerCase().includes(wanted));
  }, [files, text]);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!files) return <SkeletonRows />;
  const total = files.reduce((sum, { size }) => sum + size, 0);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-3 px-pad py-2">
        <SearchInput
          value={text}
          onValueChange={setText}
          label={t("files.search")}
          className="min-w-40 max-w-80 flex-1"
        />
        <span className="tabular text-muted text-sm">
          {t("files.total", { count: files.length, size: formatBytes(total, i18n.language) })}
        </span>
      </div>
      <VirtualList
        items={shown}
        getKey={keyOf}
        getText={keyOf}
        getLabel={(file) =>
          [
            file.path,
            formatBytes(file.size, i18n.language),
            t(`files.${stateOf(file)}`),
            changed.has(file.path) && t("files.changed"),
          ]
            .filter(Boolean)
            .join(", ")
        }
        label={t("tabs.files")}
        selectedKeys={selected}
        onSelectionChange={setSelected}
        contextMenu={([file]) =>
          file
            ? [
                {
                  id: "lock",
                  label: t("locks.lock"),
                  icon: Lock,
                  onSelect: () => void lock(repoId, file.path, remote),
                },
                {
                  id: "copy",
                  label: t("files.copy"),
                  icon: Copy,
                  onSelect: () => void copyText(file.path),
                },
              ]
            : []
        }
        empty={
          <EmptyState
            title={text ? t("files.none") : t("files.empty")}
            guidance={text ? undefined : t("files.emptyHelp")}
          />
        }
        renderRow={(file) => {
          const state = stateOf(file);
          const Icon = state === "here" ? FileBox : state === "pointer" ? CircleDashed : CloudDownload;
          return (
            <>
              <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
              <FilePath path={file.path} className="ml-2.5 min-w-0 flex-1" />
              {changed.has(file.path) && <Badge tone="modified">{t("files.changed")}</Badge>}
              {state !== "here" && <span className="ml-3 text-muted text-sm">{t(`files.${state}`)}</span>}
              <span className="tabular ml-3 w-20 shrink-0 text-right text-muted text-sm">
                {formatBytes(file.size, i18n.language)}
              </span>
            </>
          );
        }}
      />
    </div>
  );
}
