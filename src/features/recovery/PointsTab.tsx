import { FileText, GitBranch, ShieldCheck, TriangleAlert, Undo2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  ErrorState,
  Explain,
  FilePath,
  formatRelative,
  RelativeTime,
  SkeletonRows,
  VirtualList,
} from "@/components";
import { undoLabel } from "@/extensions";
import { useUndoState } from "@/ipc/operation";
import { useUndoPreview } from "@/ipc/reflog";
import type { Repository, UndoEntry } from "@/ipc/types";
import { describeConflict, revertEntry } from "./actions";
import { SplitView } from "./SplitView";

const keyOf = ({ id }: UndoEntry) => id;
const shortRef = (name: string) => name.replace(/^refs\/(heads|remotes|tags)\//, "");

/** The journal of the application: each operation that changed something, and what undoing it brings back. */
export function PointsTab({ repo }: { repo: Repository }) {
  const { t, i18n } = useTranslation("recovery");
  const { data, error, refetch } = useUndoState(repo.id);
  const [selected, setSelected] = useState<string | null>(null);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows />;
  const { entries } = data;
  if (entries.length === 0) {
    return <EmptyState icon={ShieldCheck} title={t("points.none")} description={t("points.noneHelp")} />;
  }
  const current = entries.find(({ id }) => id === selected) ?? entries[0];
  const list = (
    <VirtualList
      items={entries}
      getKey={keyOf}
      getText={(entry) => undoLabel(entry, entries)}
      getLabel={(entry) =>
        [
          undoLabel(entry, entries),
          formatRelative(new Date(entry.createdAt), Date.now(), i18n.language),
        ].join(", ")
      }
      label={t("points.list")}
      rowHeight={48}
      selectedKeys={current ? [current.id] : []}
      onSelectionChange={([key]) => setSelected(key ?? null)}
      renderRow={(entry) => (
        <>
          <span className="min-w-0 flex-1 leading-tight">
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate">{undoLabel(entry, entries)}</span>
              {entry.reverts !== null && <Badge>{t("points.undone")}</Badge>}
              {!entry.finished && <Badge tone="modified">{t("points.unfinished")}</Badge>}
            </span>
            <span className="block truncate text-muted text-sm">
              {t("points.on", {
                head: /^[0-9a-f]{40,}$/.test(entry.head) ? entry.head.slice(0, 8) : entry.head,
              })}
            </span>
          </span>
          <RelativeTime value={entry.createdAt} short className="ml-3 shrink-0 text-sm text-subtle" />
        </>
      )}
    />
  );
  return (
    <SplitView id="recovery.points" list={list}>
      {current && <Point key={current.id} repo={repo} entry={current} label={undoLabel(current, entries)} />}
    </SplitView>
  );
}

function Point({ repo, entry, label }: { repo: Repository; entry: UndoEntry; label: string }) {
  const { t } = useTranslation("recovery");
  const { data, error, refetch } = useUndoPreview(repo.id, entry.id);
  const count = data ? data.refs.length + data.written.length + data.deleted.length : 0;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-2 border-line border-b px-pad py-3 compact:py-2">
        <div>
          <h3 className="font-semibold text-lg compact:text-base">{label}</h3>
          <RelativeTime value={entry.createdAt} className="text-muted text-sm" />
        </div>
        <Button
          className="self-start"
          size="sm"
          variant="primary"
          icon={Undo2}
          disabled={!data || count === 0}
          onClick={() => void revertEntry(repo.id, entry.id, label)}
        >
          {t("points.action")}
        </Button>
        <Explain>{t("points.explain")}</Explain>
      </div>
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data ? (
        <SkeletonRows count={4} />
      ) : (
        <div className="flex flex-col gap-4 px-pad py-3">
          {data.conflicts.length > 0 && (
            <Banner tone="warning" className="rounded-control" title={t("points.changed")}>
              {data.conflicts.slice(0, 6).map(describeConflict).join(", ")}
            </Banner>
          )}
          {entry.uncovered.length > 0 && (
            <Part icon={TriangleAlert} title={t("points.uncovered", { count: entry.uncovered.length })}>
              {entry.uncovered.map(({ path, reason }) => (
                <span key={path} className="flex min-w-0 items-center gap-2">
                  <FilePath path={path} />
                  <span className="shrink-0 text-muted">{t(`points.reason.${reason}`)}</span>
                </span>
              ))}
            </Part>
          )}
          {count === 0 && <p className="text-muted">{t("points.nothing")}</p>}
          {data.refs.length > 0 && (
            <Part icon={GitBranch} title={t("points.refs", { count: data.refs.length })}>
              {data.refs.map((name) => (
                <span key={name}>{shortRef(name)}</span>
              ))}
            </Part>
          )}
          {data.written.length > 0 && (
            <Part icon={FileText} title={t("points.written", { count: data.written.length })}>
              {data.written.map((path) => (
                <FilePath key={path} path={path} />
              ))}
            </Part>
          )}
          {data.deleted.length > 0 && (
            <Part icon={FileText} title={t("points.deleted", { count: data.deleted.length })}>
              {data.deleted.map((path) => (
                <FilePath key={path} path={path} />
              ))}
            </Part>
          )}
        </div>
      )}
    </div>
  );
}

const maxShown = 200;

function Part({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof FileText;
  title: string;
  children: ReactNode[];
}) {
  const { t } = useTranslation("recovery");
  return (
    <section>
      <h4 className="mb-1 flex items-center gap-2 font-medium">
        <Icon className="size-4 text-muted" aria-hidden />
        {title}
      </h4>
      <ul className="ml-6 text-sm">
        {children.slice(0, maxShown).map((child, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a list that is only shown
          <li key={i} className="py-0.5">
            {child}
          </li>
        ))}
        {children.length > maxShown && (
          <li className="text-muted">{t("distance.more", { count: children.length - maxShown })}</li>
        )}
      </ul>
    </section>
  );
}
