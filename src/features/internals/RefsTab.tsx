import { ArrowRight, MoveRight, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { InspectedRef } from "@/bindings/InspectedRef";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Menu,
  openDialog,
  PanelHeader,
  SearchInput,
  SkeletonRows,
  SplitView,
  VirtualList,
} from "@/components";
import { useEvaluation, useHeadRef, useInspectedRefs } from "@/ipc/plumbing";
import type { RepoId } from "@/ipc/types";
import { inspect, removeRef } from "./actions";
import { MoveRefDialog, PointRefDialog } from "./RefDialogs";

/** Every ref as git stores it, those that other screens hide included. */
export function RefsTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("internals");
  const { data, error, refetch } = useInspectedRefs(repoId);
  const target = useHeadRef(repoId).data;
  const head = useEvaluation(repoId, "HEAD").data;
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const refs = useMemo(() => {
    const own: InspectedRef[] = head
      ? [{ name: "HEAD", oid: head.oid, kind: head.kind, symbolicTarget: target ?? null, peeled: null }]
      : [];
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    return [...own, ...(data ?? [])].filter(({ name, oid }) =>
      words.every((word) => name.toLowerCase().includes(word) || oid.startsWith(word)),
    );
  }, [data, head, target, text]);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows />;
  const current = refs.find(({ name }) => name === selected);
  return (
    <SplitView
      id="internals.refs"
      list={
        <>
          <div className="flex shrink-0 items-center gap-2 border-line border-b px-pad py-2 compact:py-1">
            <div className="min-w-0 flex-1">
              <SearchInput value={text} onValueChange={setText} label={t("refs.search")} />
            </div>
            <Menu
              align="end"
              trigger={
                <Button size="sm" icon={Plus}>
                  {t("refs.new")}
                </Button>
              }
              entries={[
                {
                  id: "direct",
                  label: t("refs.newDirect"),
                  onSelect: () => void openDialog(<MoveRefDialog repoId={repoId} />),
                },
                {
                  id: "symbolic",
                  label: t("refs.newSymbolic"),
                  onSelect: () => void openDialog(<PointRefDialog repoId={repoId} />),
                },
              ]}
            />
          </div>
          <VirtualList
            className="min-h-0 flex-1"
            label={t("refs.list")}
            items={refs}
            getKey={({ name }) => name}
            getText={({ name }) => name}
            selectedKeys={current ? [current.name] : []}
            onSelectionChange={(_, key) => setSelected(key)}
            onActivate={({ name }) => inspect(repoId, name)}
            onDelete={([ref]) => ref && ref.name !== "HEAD" && void removeRef(repoId, ref)}
            empty={<EmptyState title={t("refs.none")} />}
            renderRow={({ name, oid, symbolicTarget }) => (
              <>
                <span className="min-w-0 flex-1 truncate font-mono text-sm" title={name}>
                  {name}
                </span>
                {symbolicTarget ? (
                  <span className="ml-3 flex min-w-0 max-w-[45%] items-center gap-1 text-muted text-sm">
                    <ArrowRight className="size-3.5 shrink-0" aria-label={t("refs.follows")} />
                    <span className="truncate font-mono">{symbolicTarget}</span>
                  </span>
                ) : (
                  <code className="ml-3 shrink-0 text-sm text-subtle">{oid.slice(0, 8)}</code>
                )}
              </>
            )}
          />
        </>
      }
    >
      {current ? (
        <Detail repoId={repoId} reference={current} />
      ) : (
        <EmptyState icon={MoveRight} title={t("refs.choose")} description={t("refs.purpose")} />
      )}
    </SplitView>
  );
}

function Detail({ repoId, reference }: { repoId: RepoId; reference: InspectedRef }) {
  const { t } = useTranslation("internals");
  const { name, oid, kind, symbolicTarget, peeled } = reference;
  const isHead = name === "HEAD";
  return (
    <>
      <PanelHeader
        title={name}
        meta={symbolicTarget && <Badge tone="accent">{t("refs.symbolic")}</Badge>}
        actions={
          <Button size="sm" icon={Search} onClick={() => inspect(repoId, oid)}>
            {t("inspect")}
          </Button>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto p-pad">
        <dl className="grid grid-cols-[max-content_1fr] items-baseline gap-x-5 gap-y-1.5">
          {symbolicTarget && (
            <>
              <dt className="text-muted text-sm">{t("refs.follows")}</dt>
              <dd className="select-text break-all font-mono text-sm">{symbolicTarget}</dd>
            </>
          )}
          <dt className="text-muted text-sm">{t(`kind.${kind}`)}</dt>
          <dd className="select-text break-all font-mono text-sm">{oid}</dd>
          {peeled && (
            <>
              <dt className="text-muted text-sm">{t("refs.peeled")}</dt>
              <dd className="select-text break-all font-mono text-sm">{peeled}</dd>
            </>
          )}
        </dl>
        <div className="mt-5 flex flex-wrap gap-2">
          {!isHead && (
            <Button
              icon={Pencil}
              onClick={() => void openDialog(<MoveRefDialog repoId={repoId} reference={reference} />)}
            >
              {t("refs.moveOpen")}
            </Button>
          )}
          {(isHead || symbolicTarget) && (
            <Button
              icon={ArrowRight}
              onClick={() => void openDialog(<PointRefDialog repoId={repoId} reference={reference} />)}
            >
              {t("refs.pointOpen")}
            </Button>
          )}
          {!isHead && (
            <Button variant="danger-ghost" icon={Trash2} onClick={() => void removeRef(repoId, reference)}>
              {t("refs.delete")}
            </Button>
          )}
        </div>
        <p className="mt-3 max-w-[60ch] text-pretty text-muted text-sm">
          {t(isHead ? "refs.headHelp" : "refs.editHelp")}
        </p>
      </div>
    </>
  );
}
