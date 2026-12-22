import {
  ArrowDownToLine,
  CircleCheck,
  CircleDot,
  Cloud,
  CloudOff,
  Copy,
  GitBranch,
  type LucideIcon,
  MoreHorizontal,
  MoveRight,
  Pencil,
  PlugZap,
  Plus,
  Tag as TagIcon,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AdvertisedRef } from "@/bindings/AdvertisedRef";
import {
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  PanelHeader,
  Select,
  SkeletonRows,
  Tabs,
  VirtualList,
} from "@/components";
import { targetMenuEntries, type ViewProps } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { useBranches, useTags } from "@/ipc/branch";
import { useRemotes, useServerRefs } from "@/ipc/remote";
import type { Remote, RepoId } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { deleteServerRef, fetchOne, isUsualRefspec, openEdit, prune, setDefault } from "./actions";
import { maskUrl, type ServerChange, serverChanges } from "./model";

export default function RemoteDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("remotes");
  const { data: remotes } = useRemotes(repoId);
  const [[name]] = useViewSelection(repoId, viewId);
  if (!remotes) return <SkeletonRows />;
  const remote = remotes.find((item) => item.name === name);
  if (!remote) return <PanelHeader title={t("gone")} />;
  return <Detail key={remote.name} repoId={repoId} remote={remote} />;
}

const none = "";

function Detail({ repoId, remote }: { repoId: RepoId; remote: Remote }) {
  const { t } = useTranslation("remotes");
  const { name, urls, pushUrls, fetchRefspecs } = remote;
  const branches = useBranches(repoId).data ?? [];
  const own = branches.filter((branch) => branch.remote === name);
  const byDefault = own.find((branch) => branch.isDefault)?.shortName;
  return (
    <>
      <PanelHeader
        title={name}
        actions={
          <Menu
            align="end"
            trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
            entries={() => targetMenuEntries("remote", { repoId, remote })}
          />
        }
      />
      <div className="max-h-[52%] shrink-0 overflow-y-auto border-line border-b px-pad py-3 compact:py-2">
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
          <Fact name={t("facts.url")}>
            {urls.map((url) => (
              <Address key={url} url={url} />
            ))}
          </Fact>
          {pushUrls.length > 0 && (
            <Fact name={t("facts.pushUrl")}>
              {pushUrls.map((url) => (
                <Address key={url} url={url} />
              ))}
            </Fact>
          )}
          <Fact name={t("facts.default")}>
            <Select
              size="sm"
              label={t("facts.default")}
              className="max-w-64"
              value={byDefault ?? none}
              onValueChange={(value) => void setDefault(repoId, name, value === none ? null : value)}
              options={[
                { value: none, label: t("default.none") },
                { value: "auto", label: t("default.auto") },
                ...own.map(({ shortName }) => ({ value: shortName, label: shortName })),
              ]}
            />
          </Fact>
          {!isUsualRefspec(remote) && (
            <Fact name={t("facts.refspecs")}>
              <code className="select-text whitespace-pre-wrap break-all text-xs">
                {fetchRefspecs.join("\n")}
              </code>
            </Fact>
          )}
        </dl>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="primary"
            icon={ArrowDownToLine}
            onClick={() => void fetchOne(repoId, name)}
          >
            {t("fetch.submit")}
          </Button>
          <Button size="sm" icon={Pencil} onClick={() => void openEdit(repoId, remote)}>
            {t("edit.open")}
          </Button>
          <Button size="sm" icon={CloudOff} onClick={() => void prune(repoId, name)}>
            {t("prune.open")}
          </Button>
        </div>
      </div>
      <Server repoId={repoId} name={name} />
    </>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-subtle">{name}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

function Address({ url }: { url: string }) {
  const { t } = useTranslation("remotes");
  const shown = maskUrl(url);
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="select-text break-all font-mono">{shown}</span>
      <IconButton icon={Copy} size="sm" label={t("menu.copyUrl")} onClick={() => void copyText(shown)} />
    </span>
  );
}

const changeIcons: Record<ServerChange["kind"], LucideIcon> = {
  new: Plus,
  moved: MoveRight,
  gone: CloudOff,
  newTag: TagIcon,
  movedTag: TagIcon,
};
const changeKey = (change: ServerChange) => change.fullName;
const refKey = (ref: AdvertisedRef) => ref.name;
const short = (name: string) => name.replace(/^refs\/(heads|tags)\//, "");

/** What the server says when asked: whether it answers, what a fetch would bring, all it has. */
function Server({ repoId, name }: { repoId: RepoId; name: string }) {
  const { t } = useTranslation("remotes");
  const { data, error, isFetching, refetch } = useServerRefs(repoId, name);
  const branches = useBranches(repoId).data ?? [];
  const tags = useTags(repoId).data ?? [];
  if (error && !isFetching) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) {
    return (
      <EmptyState
        icon={PlugZap}
        title={t("server.title")}
        guidance={t("server.help")}
        actions={
          <Button icon={Cloud} loading={isFetching} onClick={() => void refetch()}>
            {t("server.ask")}
          </Button>
        }
      />
    );
  }
  const changes = serverChanges(data.refs, name, branches, tags);
  const isKnown = (ref: AdvertisedRef) =>
    branches.some((branch) => branch.sha === ref.oid) ||
    tags.some((tag) => tag.target === (ref.peeled ?? ref.oid));
  const remove = async (ref: AdvertisedRef) => {
    if (await deleteServerRef(repoId, name, ref, isKnown(ref))) void refetch();
  };
  const defaultName = data.defaultBranch && short(data.defaultBranch);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="flex shrink-0 items-center gap-2 px-pad py-2 text-sm" aria-live="polite">
        <CircleCheck className="size-icon shrink-0 text-added" aria-hidden />
        <span className="min-w-0 flex-1">
          {defaultName ? t("server.works", { name: defaultName }) : t("server.empty")}
        </span>
        <Button size="sm" variant="ghost" loading={isFetching} onClick={() => void refetch()}>
          {t("server.again")}
        </Button>
      </p>
      <Tabs
        label={t("server.title")}
        items={[
          {
            value: "changes",
            label: t("server.changes"),
            count: changes.length,
            content: (
              <VirtualList
                items={changes}
                getKey={changeKey}
                label={t("server.changes")}
                empty={<EmptyState icon={CircleCheck} title={t("server.nothing")} />}
                renderRow={(change) => {
                  const Icon = changeIcons[change.kind];
                  return (
                    <>
                      <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
                      <span className="ml-2.5 min-w-0 flex-1 truncate">{change.name}</span>
                      <span className="ml-3 shrink-0 text-muted text-sm">
                        {t(`server.change.${change.kind}`)}
                      </span>
                    </>
                  );
                }}
              />
            ),
          },
          {
            value: "refs",
            label: t("server.refs"),
            count: data.refs.length,
            content: (
              <VirtualList
                items={data.refs}
                getKey={refKey}
                getText={({ name: ref }) => short(ref)}
                label={t("server.refs")}
                onDelete={([ref]) => ref && void remove(ref)}
                contextMenu={([ref]) =>
                  ref
                    ? [
                        {
                          id: "copy",
                          label: t("menu.copyName"),
                          icon: Copy,
                          onSelect: () => void copyText(short(ref.name)),
                        },
                        { type: "separator", id: "danger" },
                        {
                          id: "delete",
                          label: t("deleteRef.open", { remote: name }),
                          icon: Trash2,
                          danger: true,
                          shortcut: "delete",
                          onSelect: () => void remove(ref),
                        },
                      ]
                    : []
                }
                renderRow={(ref) => {
                  const Icon = ref.name.startsWith("refs/tags/")
                    ? TagIcon
                    : ref.name.startsWith("refs/heads/")
                      ? GitBranch
                      : CircleDot;
                  return (
                    <>
                      <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
                      <span className="ml-2.5 min-w-0 flex-1 truncate">{short(ref.name)}</span>
                      <code className="ml-3 shrink-0 text-subtle text-xs">{ref.oid.slice(0, 8)}</code>
                    </>
                  );
                }}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
