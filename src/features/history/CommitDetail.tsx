import {
  ChevronDown,
  Copy,
  GitCommitVertical,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  ShieldX,
} from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Commit } from "@/bindings/Commit";
import type { CommitDetail as Detail } from "@/bindings/CommitDetail";
import type { CommitSignatureStatus } from "@/bindings/CommitSignatureStatus";
import type { Person } from "@/bindings/Person";
import type { StashEntry } from "@/bindings/StashEntry";
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  PanelHeader,
  RelativeTime,
  Sha,
  SkeletonRows,
  Tabs,
  type Tone,
} from "@/components";
import { commitTarget, RefBadges } from "@/components/graph";
import { Slot, targetMenuEntries, useDetailTabs, type ViewProps } from "@/extensions";
import { useCommit, useLog, useLogStashes, useSignature } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { ChangedFiles } from "./ChangedFiles";
import { CompareView } from "./CompareView";
import { copyText } from "./clipboard";
import { toQuery } from "./query";
import { showCommit, useFilters } from "./store";

export default function CommitDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("history");
  const [selected] = useViewSelection(repoId, viewId);
  const stashes = useLogStashes(repoId).data;
  const [first, second] = selected;
  if (selected.length === 2 && first && second) {
    return (
      <>
        <PanelHeader
          title={t("compare.title")}
          actions={<SeveralActions repoId={repoId} oids={selected} />}
        />
        {/* The list keeps the newest first: the comparison goes from the older to the newer. */}
        <CompareView key={`${second}..${first}`} repoId={repoId} from={second} to={first} />
      </>
    );
  }
  if (selected.length > 2) {
    return (
      <EmptyState
        title={t("several", { count: selected.length })}
        description={t("severalHelp")}
        actions={<SeveralActions repoId={repoId} oids={selected} />}
      />
    );
  }
  const stash = stashes?.find((item) => item.oid === first);
  if (stash) return <Stash repoId={repoId} stash={stash} />;
  return <Single repoId={repoId} oid={first ?? null} />;
}

function Single({ repoId, oid }: { repoId: RepoId; oid: string | null }) {
  const { t } = useTranslation("history");
  const { data, error, refetch } = useCommit(repoId, oid);
  return (
    <>
      <PanelHeader
        title={t("commit")}
        meta={oid && <Sha value={oid} />}
        actions={
          oid && (
            <>
              <IconButton
                icon={Copy}
                size="sm"
                label={t("menu.copyHash")}
                onClick={() => void copyText(oid)}
              />
              {data && <CommitActions repoId={repoId} commits={[data.commit]} />}
            </>
          )
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data ? (
        <SkeletonRows />
      ) : (
        <Content key={data.commit.oid} repoId={repoId} detail={data} />
      )}
    </>
  );
}

/** The menu of the list, for those who do not think of a right click. */
function CommitActions({ repoId, commits }: { repoId: RepoId; commits: readonly Commit[] }) {
  const { t } = useTranslation("history");
  const target = {
    repoId,
    commits: commits.map(({ oid, subject, parents }) => ({ sha: oid, subject, parents })),
  };
  return (
    <Menu
      align="end"
      trigger={
        <Button size="sm">
          {t("actions")}
          <ChevronDown className="size-4 text-subtle" aria-hidden />
        </Button>
      }
      entries={targetMenuEntries("commit", target)}
    />
  );
}

/** What can be done with several commits together, those of the list. */
function SeveralActions({ repoId, oids }: { repoId: RepoId; oids: readonly string[] }) {
  const filters = useFilters(repoId);
  const { data } = useLog(repoId, toQuery(filters));
  const loaded = new Map(
    data?.pages.flatMap(({ rows }) => rows.map(({ commit }) => [commit.oid, commit] as const)),
  );
  const commits = oids.flatMap((oid) => loaded.get(oid) ?? []);
  return commits.length === oids.length && <CommitActions repoId={repoId} commits={commits} />;
}

function Stash({ repoId, stash }: { repoId: RepoId; stash: StashEntry }) {
  const { t } = useTranslation("history");
  return (
    <>
      <PanelHeader title={`stash@{${stash.index}}`} meta={<Sha value={stash.oid} />} />
      <div className="shrink-0 border-line border-b px-pad py-3 compact:py-2">
        <h3 className="select-text font-semibold text-lg">{stash.message}</h3>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-muted text-sm">
          <RelativeTime value={stash.time * 1000} />
          <span>{t("stashBase")}</span>
          <Link repoId={repoId} oid={stash.base} />
        </p>
      </div>
      <ChangedFiles repoId={repoId} target={{ type: "commit", revision: stash.oid }} sha={stash.oid} />
    </>
  );
}

/** A commit id that moves the history to it. */
function Link({ repoId, oid }: { repoId: RepoId; oid: string }) {
  const { t } = useTranslation("history");
  return (
    <button
      type="button"
      onClick={() => showCommit(repoId, oid)}
      aria-label={t("goTo.commit", { hash: oid.slice(0, 8) })}
      className="rounded-control border border-line-control/60 px-1.5 font-mono text-accent-text text-xs hover:bg-hover"
    >
      {oid.slice(0, 8)}
    </button>
  );
}

const signatures: Record<CommitSignatureStatus, { tone: Tone; icon: typeof ShieldCheck }> = {
  unsigned: { tone: "neutral", icon: ShieldQuestion },
  good: { tone: "added", icon: ShieldCheck },
  goodUntrusted: { tone: "modified", icon: ShieldAlert },
  bad: { tone: "removed", icon: ShieldX },
  expiredSignature: { tone: "modified", icon: ShieldAlert },
  expiredKey: { tone: "modified", icon: ShieldAlert },
  revokedKey: { tone: "removed", icon: ShieldX },
  cannotCheck: { tone: "neutral", icon: ShieldQuestion },
};

function Signature({ repoId, oid }: { repoId: RepoId; oid: string }) {
  const { t } = useTranslation("history");
  const signature = useSignature(repoId, oid).data?.[0];
  if (!signature) return <span className="text-subtle">{t("signature.checking")}</span>;
  const { tone, icon } = signatures[signature.status];
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      <Badge tone={tone} icon={icon} title={signature.output || undefined}>
        {t(`signature.${signature.status}`)}
      </Badge>
      {signature.signer && <span className="truncate text-muted">{signature.signer}</span>}
    </span>
  );
}

function Signed({ person, role }: { person: Person; role: string }) {
  const { t, i18n } = useTranslation("history");
  return (
    <div className="flex items-center gap-2.5">
      <Avatar name={person.name} size={28} />
      <div className="min-w-0 leading-tight">
        <p className="truncate">
          <span className="sr-only">{t("role", { role })} </span>
          <span className="font-medium">{person.name}</span>{" "}
          <span className="select-text text-sm text-subtle">{person.email}</span>
        </p>
        <p className="text-muted text-sm">
          {role},{" "}
          {new Date(person.time * 1000).toLocaleString(i18n.language, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </p>
      </div>
    </div>
  );
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-subtle">{name}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1">{children}</dd>
    </>
  );
}

/** Children are not part of a commit: they are those found in what the list has read. */
function useChildren(repoId: RepoId, oid: string): string[] {
  const filters = useFilters(repoId);
  const query = useMemo(() => toQuery(filters), [filters]);
  const { data } = useLog(repoId, query);
  return useMemo(
    () =>
      data?.pages.flatMap((page) =>
        page.rows.flatMap(({ commit }) => (commit.parents.includes(oid) ? [commit.oid] : [])),
      ) ?? [],
    [data, oid],
  );
}

function Content({ repoId, detail }: { repoId: RepoId; detail: Detail }) {
  const { t } = useTranslation("history");
  const { commit, body } = detail;
  const { author, committer } = commit;
  const target = commitTarget({ commit, graph: null });
  const extra = useDetailTabs("commit", { repoId, commits: [target] });
  const children = useChildren(repoId, commit.oid);
  const sameHand = author.email === committer.email && author.time === committer.time;
  return (
    <>
      <div className="max-h-[46%] shrink-0 overflow-y-auto border-line border-b px-pad py-3 compact:py-2">
        <h3 className="select-text text-pretty font-semibold text-lg">{commit.subject}</h3>
        <div className="mt-2.5 flex flex-col gap-2 compact:mt-1.5 compact:gap-1">
          <Signed person={author} role={t("author")} />
          {!sameHand && <Signed person={committer} role={t("committer")} />}
        </div>
        {commit.refs.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            <RefBadges refs={commit.refs} />
          </div>
        )}
        <div className="mt-2.5 flex flex-wrap gap-2 empty:hidden">
          <Slot name="history.commit" repoId={repoId} commit={target} />
        </div>
        {body && (
          <p className="mt-2.5 max-w-[72ch] select-text whitespace-pre-wrap text-pretty text-muted">{body}</p>
        )}
        <dl className="mt-3 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 text-sm compact:mt-2">
          <Row name={t("parents", { count: commit.parents.length })}>
            {commit.parents.length === 0 ? (
              <span className="text-muted">{t("noParent")}</span>
            ) : (
              commit.parents.map((oid) => <Link key={oid} repoId={repoId} oid={oid} />)
            )}
          </Row>
          {children.length > 0 && (
            <Row name={t("children", { count: children.length })}>
              {children.map((oid) => (
                <Link key={oid} repoId={repoId} oid={oid} />
              ))}
            </Row>
          )}
          <Row name={t("signature.label")}>
            <Signature repoId={repoId} oid={commit.oid} />
          </Row>
        </dl>
        {commit.parents.length > 1 && (
          <p className="mt-2 flex items-center gap-1.5 text-muted text-sm">
            <GitCommitVertical className="size-3.5 shrink-0" aria-hidden />
            {t("mergeFiles")}
          </p>
        )}
      </div>
      {extra.length === 0 ? (
        <Files repoId={repoId} oid={commit.oid} />
      ) : (
        <Tabs
          label={t("details")}
          items={[
            { value: "files", label: t("files"), content: <Files repoId={repoId} oid={commit.oid} /> },
            ...extra,
          ]}
        />
      )}
    </>
  );
}

function Files({ repoId, oid }: { repoId: RepoId; oid: string }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <ChangedFiles repoId={repoId} target={{ type: "commit", revision: oid }} sha={oid} />
    </div>
  );
}
