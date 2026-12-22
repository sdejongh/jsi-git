import {
  CircleHelp,
  Copy,
  MoreHorizontal,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Trash2,
  Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TagSignatureStatus } from "@/bindings/TagSignatureStatus";
import {
  Avatar,
  Badge,
  Button,
  cn,
  Disclosure,
  ErrorState,
  IconButton,
  Menu,
  PanelHeader,
  RelativeTime,
  SkeletonRows,
} from "@/components";
import { openCommit } from "@/components/refs";
import { targetMenuEntries, type ViewProps } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { useTags } from "@/ipc/branch";
import { useTag, useTagVerification } from "@/ipc/tag";
import type { RepoId, Tag } from "@/ipc/types";
import { useViewSelection } from "@/stores/workspace";
import { deleteTags, openPush } from "./actions";
import { kindOf } from "./model";

export default function TagDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("tags");
  const { data: tags } = useTags(repoId);
  const [selected] = useViewSelection(repoId, viewId);
  if (!tags) return <SkeletonRows />;
  const chosen = tags.filter((tag) => selected.includes(tag.name));
  const [first] = chosen;
  if (!first) return <PanelHeader title={t("gone")} />;
  if (chosen.length === 1) return <One key={first.name} repoId={repoId} tag={first} />;
  return (
    <>
      <PanelHeader
        title={t("several", { count: chosen.length })}
        actions={
          <Menu
            align="end"
            trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
            entries={() => targetMenuEntries("tags", { repoId, tags: chosen })}
          />
        }
      />
      <ul className="min-h-0 flex-1 overflow-y-auto p-pad">
        {chosen.map((tag) => (
          <li key={tag.name} className="border-line border-b py-2 compact:py-1">
            <p className="break-all font-medium">{tag.name}</p>
            <p className="truncate text-muted text-sm">{tag.subject}</p>
          </li>
        ))}
      </ul>
      <div className="flex shrink-0 justify-end gap-2 border-line border-t p-pad">
        <Button variant="danger-ghost" icon={Trash2} onClick={() => void deleteTags(repoId, chosen)}>
          {t("delete.confirm", { count: chosen.length })}
        </Button>
        <Button icon={Upload} onClick={() => void openPush(repoId, chosen)}>
          {t("push.several", { count: chosen.length })}
        </Button>
      </div>
    </>
  );
}

function One({ repoId, tag }: { repoId: RepoId; tag: Tag }) {
  const { t } = useTranslation("tags");
  const { data, error, refetch } = useTag(repoId, tag.name);
  const kind = kindOf(tag);
  const annotation = data?.annotation;
  return (
    <>
      <PanelHeader
        title={t("detail")}
        meta={<Badge>{t(`kind.${kind}`)}</Badge>}
        actions={
          <Menu
            align="end"
            trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
            entries={() => targetMenuEntries("tag", { repoId, tag })}
          />
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-pad py-3 compact:py-2">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <h3 className="flex min-w-0 flex-1 basis-40 items-center gap-1 font-semibold text-lg">
            <span className="select-text break-all">{tag.name}</span>
            <IconButton
              icon={Copy}
              size="sm"
              label={t("menu.copy")}
              onClick={() => void copyText(tag.name)}
            />
          </h3>
          <Button size="sm" icon={Upload} onClick={() => void openPush(repoId, [tag])}>
            {t("push.one")}
          </Button>
        </div>
        <button
          type="button"
          title={t("showCommit")}
          onClick={() => openCommit(repoId, tag.target)}
          className="mt-2 flex w-full min-w-0 items-center gap-2.5 rounded-control border border-line bg-raised px-2.5 py-1.5 text-left hover:bg-hover"
        >
          <span className="min-w-0 flex-1 truncate">
            {data && data.targetType !== "commit"
              ? t(`target.${data.targetType}`)
              : tag.annotation
                ? t("target.commit")
                : tag.subject}
          </span>
          <code className="shrink-0 text-subtle text-xs">{tag.target.slice(0, 8)}</code>
        </button>
        {error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : !data ? (
          <SkeletonRows count={3} />
        ) : annotation ? (
          <>
            <p className="mt-4 flex items-center gap-2 text-sm">
              <Avatar name={annotation.taggerName} size={20} />
              <span>{annotation.taggerName}</span>
              {annotation.time !== null && (
                <RelativeTime value={annotation.time * 1000} className="text-muted" />
              )}
            </p>
            <p className="mt-2 max-w-[80ch] select-text whitespace-pre-wrap text-pretty">
              {annotation.message.trim()}
            </p>
            {annotation.isSigned && <Signature repoId={repoId} name={tag.name} />}
          </>
        ) : (
          <p className="mt-4 text-pretty text-muted">{t("lightweightHelp")}</p>
        )}
      </div>
    </>
  );
}

const looks: Record<TagSignatureStatus, [icon: typeof ShieldCheck, colour: string]> = {
  good: [ShieldCheck, "text-added"],
  untrusted: [ShieldAlert, "text-modified"],
  bad: [ShieldX, "text-removed"],
  expired: [ShieldAlert, "text-modified"],
  revoked: [ShieldX, "text-removed"],
  unknownKey: [CircleHelp, "text-muted"],
  unsigned: [CircleHelp, "text-muted"],
  cannotCheck: [CircleHelp, "text-muted"],
};

function Signature({ repoId, name }: { repoId: RepoId; name: string }) {
  const { t } = useTranslation("tags");
  const { data, error, refetch } = useTagVerification(repoId, name);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <p className="mt-4 text-muted text-sm">{t("signature.checking")}</p>;
  const [Icon, colour] = looks[data.status];
  return (
    <section className="mt-4 rounded-control border border-line p-3" aria-live="polite">
      <h4 className="flex items-center gap-2 font-medium">
        <Icon className={cn("size-icon shrink-0", colour)} aria-hidden />
        {t(`signature.${data.status}`)}
      </h4>
      <p className="mt-1 text-pretty text-muted text-sm">{t(`signature.${data.status}Help`)}</p>
      {(data.signer || data.key) && (
        <p className="mt-1 select-text break-all text-sm">
          {data.signer} {data.key && <code className="text-subtle">{data.key}</code>}
        </p>
      )}
      {data.output.trim() !== "" && (
        <Disclosure title={t("signature.output")} defaultOpen={false} className="mt-2 border-0 pt-0">
          <pre className="select-text overflow-x-auto whitespace-pre-wrap rounded-control bg-sunken p-2 text-xs">
            {data.output.trim()}
          </pre>
        </Disclosure>
      )}
    </section>
  );
}
