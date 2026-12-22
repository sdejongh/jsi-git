import {
  ArrowLeft,
  ArrowRight,
  Copy,
  File,
  Folder,
  GitCommitVertical,
  History,
  Pencil,
  Tag,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ObjectActor } from "@/bindings/ObjectActor";
import type { ObjectDetail } from "@/bindings/ObjectDetail";
import type { ObjectKind } from "@/bindings/ObjectKind";
import {
  Badge,
  Banner,
  Button,
  displayPath,
  EmptyState,
  ErrorState,
  IconButton,
  openDialog,
  SkeletonRows,
  VirtualList,
} from "@/components";
import { formatBytes } from "@/components/diff/images";
import { openCommit, RefPicker, toRevision, useRefs } from "@/components/refs";
import { copyText } from "@/extensions/clipboard";
import { useEvaluation, useObject } from "@/ipc/plumbing";
import { useReplacements } from "@/ipc/replace";
import type { RepoId } from "@/ipc/types";
import { removeReplacement } from "./actions";
import { EditObjectDialog } from "./EditObjectDialog";
import { actorDate, modes } from "./model";
import { step, useTrail, visit } from "./trail";

const icons: Record<ObjectKind, typeof File> = {
  commit: GitCommitVertical,
  tree: Folder,
  blob: File,
  tag: Tag,
};

/** Reads any object, and goes from one to the next by the links between them. */
export function ObjectsTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("internals");
  const { revision, canGoBack, canGoForward } = useTrail(repoId);
  const refs = useRefs(repoId);
  const [typed, setTyped] = useState(revision);
  useEffect(() => setTyped(revision), [revision]);
  const { data, error, refetch } = useObject(repoId, revision);
  return (
    <div className="flex h-full flex-col">
      <form
        className="flex shrink-0 items-center gap-2 border-line border-b px-pad py-2 compact:py-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed.trim()) visit(repoId, toRevision(refs, typed));
        }}
      >
        <IconButton
          size="sm"
          icon={ArrowLeft}
          label={t("objects.back")}
          disabled={!canGoBack}
          onClick={() => step(repoId, -1)}
        />
        <IconButton
          size="sm"
          icon={ArrowRight}
          label={t("objects.forward")}
          disabled={!canGoForward}
          onClick={() => step(repoId, 1)}
        />
        <RefPicker
          className="min-w-0 max-w-xl flex-1"
          repoId={repoId}
          value={typed}
          onChange={setTyped}
          onPick={({ fullName }) => visit(repoId, fullName)}
          label={t("objects.which")}
          placeholder={t("objects.placeholder")}
        />
        <Button type="submit" size="sm">
          {t("objects.show")}
        </Button>
      </form>
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : data ? (
        <Content key={data.oid} repoId={repoId} revision={revision} object={data} />
      ) : (
        <SkeletonRows />
      )}
    </div>
  );
}

function Content({ repoId, revision, object }: { repoId: RepoId; revision: string; object: ObjectDetail }) {
  const { t, i18n } = useTranslation("internals");
  const { oid, kind, size, content } = object;
  const Icon = icons[kind];
  const fullRef = useEvaluation(repoId, revision).data?.fullRef;
  const replacement = useReplacements(repoId).data?.find(({ original }) => original === oid);
  const canEdit = content.type !== "tree" && !(content.type === "blob" && content.isBinary);
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-line border-b px-pad py-2.5 compact:py-1.5">
        <Icon className="size-5 shrink-0 text-muted" aria-hidden />
        <div className="min-w-0 flex-1 basis-72">
          <h3 className="font-semibold">
            {t(`kind.${kind}`)}{" "}
            <span className="font-normal text-muted text-sm">{formatBytes(size, i18n.language)}</span>
          </h3>
          <p className="select-text break-all font-mono text-sm">{oid}</p>
          {fullRef && fullRef !== oid && (
            <p className="select-text break-all font-mono text-sm text-subtle">{fullRef}</p>
          )}
        </div>
        <IconButton size="sm" icon={Copy} label={t("objects.copy")} onClick={() => void copyText(oid)} />
        {canEdit && (
          <Button
            size="sm"
            icon={Pencil}
            onClick={() =>
              void openDialog(
                <EditObjectDialog repoId={repoId} oid={oid} kind={kind} isReplaced={Boolean(replacement)} />,
              )
            }
          >
            {t("objects.edit")}
          </Button>
        )}
        {kind === "commit" && (
          <Button size="sm" icon={History} onClick={() => openCommit(repoId, oid)}>
            {t("objects.history")}
          </Button>
        )}
      </div>
      {replacement && (
        <Banner
          tone="warning"
          title={t("objects.replaced")}
          actions={
            <Button size="sm" onClick={() => void removeReplacement(repoId, oid)}>
              {t("replace.remove")}
            </Button>
          }
        >
          {t("objects.replacedHelp", { oid: replacement.replacement.slice(0, 8) })}
        </Banner>
      )}
      <Body repoId={repoId} content={content} />
    </>
  );
}

/** A link to another object. */
function ObjectLink({ repoId, oid, children }: { repoId: RepoId; oid: string; children?: ReactNode }) {
  return (
    <button
      type="button"
      onClick={() => visit(repoId, oid)}
      className="rounded-row px-1 text-left font-mono text-accent-text text-sm underline-offset-2 hover:underline"
    >
      {children ?? oid}
    </button>
  );
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="py-0.5 text-muted text-sm">{name}</dt>
      <dd className="min-w-0 select-text break-words">{children}</dd>
    </>
  );
}

function Actor({ actor }: { actor: ObjectActor | null }) {
  const { t, i18n } = useTranslation("internals");
  if (!actor) return t("objects.unreadable");
  return (
    <>
      {actor.name} <span className="text-muted">&lt;{actor.email}&gt;</span>{" "}
      <span className="text-sm text-subtle">{actorDate(actor, i18n.language)}</span>
    </>
  );
}

const rows = "grid grid-cols-[max-content_1fr] items-baseline gap-x-5 gap-y-1.5";
const message =
  "mt-4 select-text whitespace-pre-wrap break-words rounded-control bg-sunken p-3 font-mono text-sm";

function Body({ repoId, content }: { repoId: RepoId; content: ObjectDetail["content"] }) {
  const { t, i18n } = useTranslation("internals");
  switch (content.type) {
    case "commit":
      return (
        <div className="min-h-0 flex-1 overflow-auto p-pad">
          <dl className={rows}>
            <Row name={t("objects.tree")}>
              <ObjectLink repoId={repoId} oid={content.tree} />
            </Row>
            <Row name={t("objects.parents", { count: content.parents.length })}>
              {content.parents.length === 0
                ? t("objects.noParent")
                : content.parents.map((oid) => (
                    <div key={oid}>
                      <ObjectLink repoId={repoId} oid={oid} />
                    </div>
                  ))}
            </Row>
            <Row name={t("objects.author")}>
              <Actor actor={content.author} />
            </Row>
            <Row name={t("objects.committer")}>
              <Actor actor={content.committer} />
            </Row>
            {content.isSigned && <Row name={t("objects.signature")}>{t("objects.signed")}</Row>}
          </dl>
          <div className={message}>{content.message}</div>
        </div>
      );
    case "tag":
      return (
        <div className="min-h-0 flex-1 overflow-auto p-pad">
          <dl className={rows}>
            <Row name={t("objects.object", { kind: t(`kind.${content.kind}`) })}>
              <ObjectLink repoId={repoId} oid={content.object} />
            </Row>
            <Row name={t("objects.name")}>{content.name}</Row>
            <Row name={t("objects.tagger")}>
              <Actor actor={content.tagger} />
            </Row>
            {content.isSigned && <Row name={t("objects.signature")}>{t("objects.signed")}</Row>}
          </dl>
          <div className={message}>{content.message}</div>
        </div>
      );
    case "tree":
      return (
        <VirtualList
          className="min-h-0 flex-1"
          label={t("objects.entries")}
          items={content.entries}
          getKey={({ name }) => name}
          getText={({ name }) => displayPath(name)}
          getLabel={({ name, kind, mode }) =>
            `${displayPath(name)}, ${t(`mode.${modes[mode] ?? "file"}`)}, ${t(`kind.${kind}`)}`
          }
          // The commit of a submodule is in another repository.
          onActivate={({ oid, kind }) => kind !== "commit" && visit(repoId, oid)}
          empty={<EmptyState title={t("objects.emptyTree")} />}
          renderRow={({ name, kind, oid, mode, size }) => {
            const Icon = icons[kind];
            return (
              <>
                <Icon className="size-icon shrink-0 text-muted" aria-hidden />
                <button
                  type="button"
                  tabIndex={-1}
                  disabled={kind === "commit"}
                  onClick={() => visit(repoId, oid)}
                  className="ml-2.5 min-w-0 flex-1 truncate text-left enabled:hover:underline"
                >
                  {displayPath(name)}
                </button>
                <span className="ml-3 w-24 shrink-0 text-right text-muted text-sm">
                  {size === null ? t(`mode.${modes[mode] ?? "file"}`) : formatBytes(size, i18n.language)}
                </span>
                <code className="ml-3 w-16 shrink-0 text-sm text-subtle">{mode}</code>
                <code className="ml-3 shrink-0 text-sm text-subtle">{oid.slice(0, 8)}</code>
              </>
            );
          }}
        />
      );
    case "blob":
      if (content.isBinary) return <EmptyState icon={File} title={t("objects.binary")} />;
      return (
        <div className="min-h-0 flex-1 overflow-auto">
          {content.truncated && (
            <p className="px-pad pt-2">
              <Badge tone="modified">{t("objects.truncated")}</Badge>
            </p>
          )}
          <pre className="select-text whitespace-pre-wrap break-words p-pad font-mono text-sm">
            {content.text}
          </pre>
        </div>
      );
  }
}
