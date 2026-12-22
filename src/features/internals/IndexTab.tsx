import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Badge,
  Checkbox,
  displayPath,
  EmptyState,
  ErrorState,
  FilePath,
  SearchInput,
  SkeletonRows,
  VirtualList,
} from "@/components";
import { useIndexEntries } from "@/ipc/plumbing";
import type { RepoId } from "@/ipc/types";
import { inspect } from "./actions";
import { modes } from "./model";

/** The staging area as git stores it: the next commit, file by file. */
export function IndexTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("internals");
  const { data, error, refetch } = useIndexEntries(repoId);
  const [text, setText] = useState("");
  const [onlySpecial, setOnlySpecial] = useState(false);
  const entries = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    return (data ?? []).filter(
      (entry) =>
        words.every((word) => entry.path.toLowerCase().includes(word) || entry.oid.startsWith(word)) &&
        (!onlySpecial ||
          entry.stage > 0 ||
          entry.assumeUnchanged ||
          entry.skipWorktree ||
          entry.intentToAdd ||
          !["100644", "100755"].includes(entry.mode)),
    );
  }, [data, text, onlySpecial]);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows />;
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-line border-b px-pad py-2 compact:py-1">
        <div className="min-w-0 max-w-md flex-1 basis-56">
          <SearchInput value={text} onValueChange={setText} label={t("index.search")} />
        </div>
        <Checkbox checked={onlySpecial} onCheckedChange={setOnlySpecial} label={t("index.special")} />
        <span className="ml-auto text-muted text-sm" role="status">
          {t("index.count", { count: entries.length })}
        </span>
      </div>
      <VirtualList
        className="min-h-0 flex-1"
        label={t("index.list")}
        items={entries}
        getKey={({ path, stage }) => `${stage}:${path}`}
        getText={({ path }) => displayPath(path)}
        onActivate={({ oid, mode }) => mode !== "160000" && inspect(repoId, oid)}
        contextMenu={([entry]) =>
          entry && entry.mode !== "160000"
            ? [
                {
                  id: "inspect",
                  label: t("inspect"),
                  icon: Search,
                  onSelect: () => inspect(repoId, entry.oid),
                },
              ]
            : []
        }
        empty={<EmptyState title={t("index.none")} />}
        renderRow={({ path, mode, oid, stage, assumeUnchanged, skipWorktree, intentToAdd }) => (
          <>
            <span className="min-w-0 flex-1 truncate">
              <FilePath path={path} />
            </span>
            <span className="ml-3 flex shrink-0 gap-1.5">
              {stage > 0 && <Badge tone="conflict">{t(`index.stage.${stage}`)}</Badge>}
              {assumeUnchanged && <Badge>{t("index.assumeUnchanged")}</Badge>}
              {skipWorktree && <Badge>{t("index.skipWorktree")}</Badge>}
              {intentToAdd && <Badge tone="added">{t("index.intentToAdd")}</Badge>}
            </span>
            <span className="ml-3 w-20 shrink-0 text-muted text-sm">
              {t(`mode.${modes[mode] ?? "file"}`)}
            </span>
            <code className="ml-3 w-16 shrink-0 text-sm text-subtle">{mode}</code>
            <button
              type="button"
              tabIndex={-1}
              disabled={mode === "160000"}
              title={t("inspect")}
              onClick={() => inspect(repoId, oid)}
              className="ml-3 shrink-0 font-mono text-accent-text text-sm enabled:hover:underline"
            >
              {oid.slice(0, 8)}
            </button>
          </>
        )}
      />
    </div>
  );
}
