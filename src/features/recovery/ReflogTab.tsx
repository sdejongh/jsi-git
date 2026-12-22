import {
  Cherry,
  CloudDownload,
  Eraser,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  History,
  type LucideIcon,
  MoreHorizontal,
  Repeat,
  RotateCcw,
  Sparkle,
} from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Badge,
  Checkbox,
  EmptyState,
  ErrorState,
  formatRelative,
  IconButton,
  Menu,
  type MenuEntry,
  openDialog,
  RelativeTime,
  SearchInput,
  Select,
  Sha,
  SkeletonRows,
  VirtualList,
} from "@/components";
import { useBranches } from "@/ipc/branch";
import { useReflog } from "@/ipc/reflog";
import type { Repository } from "@/ipc/types";
import { createBranchOn, deleteEntry, goBack } from "./actions";
import { ExpireDialog } from "./ExpireDialog";
import { filterMoves, kinds, type MoveFilter, type MoveKind, type ReadEntry, readMove } from "./moves";
import { SplitView } from "./SplitView";
import { StateDetail } from "./StateDetail";

const icons: Record<MoveKind, LucideIcon> = {
  commit: GitCommitHorizontal,
  switch: Repeat,
  reset: RotateCcw,
  merge: GitMerge,
  rebase: Sparkle,
  pick: Cherry,
  branch: GitBranch,
  remote: CloudDownload,
  other: History,
};

const keyOf = ({ index, oid }: ReadEntry) => `${index}:${oid}`;
const head = "HEAD";

/** Where HEAD and the branches have been, in words. */
export function ReflogTab({ repo, initial }: { repo: Repository; initial: string | undefined }) {
  const { t, i18n } = useTranslation("recovery");
  const [reference, setReference] = useState(initial ?? head);
  const [filter, setFilter] = useState<MoveFilter>({ text: "", kind: "all", withSteps: false });
  const [selected, setSelected] = useState<string | null>(null);
  const branches = useBranches(repo.id).data ?? [];
  const query = useReflog(repo.id, reference === head ? null : reference);
  const entries = useMemo(
    () =>
      query.data?.pages.flat().map((entry): ReadEntry => {
        const move = readMove(entry);
        return { ...entry, move, words: t(`move.${move.key}`, move.values ?? {}) };
      }),
    [query.data, t],
  );
  const shown = useDeferredValue(useMemo(() => filterMoves(entries ?? [], filter), [entries, filter]));
  const current = shown.find((entry) => keyOf(entry) === selected) ?? shown[0];
  const branch = branches.find(({ fullName }) => fullName === reference);
  // Going back moves the current branch: the past of another one says nothing about it.
  const canGoBack = reference === head || (branch?.current ?? false);
  const own = reference === head ? null : reference;
  const set = (values: Partial<MoveFilter>) => setFilter({ ...filter, ...values });
  const deletion = (entry: ReadEntry): MenuEntry => ({
    id: "delete",
    label: t("delete.action"),
    icon: Eraser,
    danger: true,
    onSelect: () => void deleteEntry(repo.id, own, entry),
  });
  const menu = ([entry]: ReadEntry[]): MenuEntry[] =>
    entry
      ? [
          {
            id: "branch",
            label: t("branch.action"),
            icon: GitBranch,
            onSelect: () => void createBranchOn(repo.id, entry.oid, entry.subject),
          },
          ...(canGoBack && entry.oid !== repo.headSha
            ? [
                {
                  id: "back",
                  label: t("goBack.action", { branch: repo.branch ?? "HEAD" }),
                  icon: History,
                  onSelect: () => void goBack(repo.id, entry.oid),
                },
              ]
            : []),
          deletion(entry),
        ]
      : [];

  const list = (
    <>
      <div className="flex shrink-0 flex-col gap-2 border-line border-b px-pad py-2.5 compact:py-1.5">
        <div className="flex items-center gap-2">
          <Select
            className="min-w-0 flex-1"
            size="sm"
            label={t("reference")}
            value={reference}
            onValueChange={(value) => {
              setReference(value);
              setSelected(null);
            }}
            options={[
              { value: head, label: t("head") },
              ...branches.map(({ fullName, name }) => ({ value: fullName, label: name })),
            ]}
          />
          <Menu
            align="end"
            trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("more")} />}
            entries={[
              {
                id: "expire",
                label: t("expire.action"),
                icon: Eraser,
                danger: true,
                onSelect: () => void openDialog(<ExpireDialog repoId={repo.id} reference={own} />),
              },
            ]}
          />
        </div>
        <div className="flex items-center gap-2">
          <SearchInput
            className="min-w-0 flex-1"
            value={filter.text}
            onValueChange={(text) => set({ text })}
            label={t("search")}
          />
          <Select<MoveFilter["kind"]>
            size="sm"
            className="w-36 shrink-0"
            label={t("kind.label")}
            value={filter.kind}
            onValueChange={(kind) => set({ kind })}
            options={(["all", ...kinds] as const).map((kind) => ({ value: kind, label: t(`kind.${kind}`) }))}
          />
        </div>
        <Checkbox
          checked={filter.withSteps}
          onCheckedChange={(withSteps) => set({ withSteps })}
          label={t("steps")}
        />
      </div>
      {query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : !entries ? (
        <SkeletonRows />
      ) : (
        <VirtualList
          items={shown}
          getKey={keyOf}
          getText={({ words }) => words}
          getLabel={({ words, subject, time }) =>
            [words, subject, formatRelative(new Date(time * 1000), Date.now(), i18n.language)]
              .filter(Boolean)
              .join(", ")
          }
          label={t("entries")}
          rowHeight={48}
          selectedKeys={current ? [keyOf(current)] : []}
          onSelectionChange={([key]) => setSelected(key ?? null)}
          contextMenu={menu}
          onEndReached={query.hasNextPage ? () => void query.fetchNextPage() : undefined}
          empty={<EmptyState icon={History} title={t(entries.length > 0 ? "noMatch" : "noEntry")} />}
          renderRow={({ move, words, subject, oid, time }) => {
            const Icon = icons[move.kind];
            return (
              <>
                <Icon className="mr-3 size-4 shrink-0 text-muted" aria-hidden />
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate">{words}</span>
                    {oid === repo.headSha && <Badge tone="accent">{t("now")}</Badge>}
                  </span>
                  <span className="block truncate text-muted text-sm">{subject}</span>
                </span>
                <span className="ml-3 flex shrink-0 flex-col items-end leading-tight">
                  <RelativeTime value={time * 1000} short className="text-sm text-subtle" />
                  <Sha value={oid} className="text-xs" />
                </span>
              </>
            );
          }}
        />
      )}
    </>
  );
  return (
    <SplitView id="recovery.reflog" list={list}>
      {current ? (
        <StateDetail
          repo={repo}
          oid={current.oid}
          title={current.words}
          meta={
            <p className="mt-0.5 text-sm text-subtle">
              <RelativeTime value={current.time * 1000} />
              {current.name && ` · ${current.name}`}
            </p>
          }
          shows="now"
          canGoBack={canGoBack}
          entries={[deletion(current)]}
        />
      ) : (
        <EmptyState icon={History} title={t("chooseEntry")} />
      )}
    </SplitView>
  );
}
