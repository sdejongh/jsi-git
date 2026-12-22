import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConflictContent } from "@/bindings/ConflictContent";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import { Button, cn, SkeletonRows } from "@/components";
import { readConflictVersion } from "@/ipc/conflict";
import { useRepoQuery } from "@/ipc/queries";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { acceptAsIs, takeSide } from "./actions";
import { useConflictText } from "./ConflictIcon";
import { sideClass } from "./colors";
import { FileHeader } from "./FileHeader";
import type { FileResolverProps } from "./FileResolver";
import { conflictOf, type DoubleRename, doubleRenameOf, outcomeOf } from "./model/files";
import { displayPath, fileName, imageType } from "./model/paths";
import { type Side, sides } from "./model/sides";
import { SideTitle } from "./SideLegend";

const TextPreview = lazy(() => import("./editor/TextPreview"));

/** For files that cannot be merged line by line: shows both versions, and keeps one. */
export function SideResolver(props: FileResolverProps & { content: ConflictContent }) {
  const { repoId, file, files, names, content } = props;
  const { t } = useTranslation("conflicts");
  const describe = useConflictText();
  const isGuided = useSettings((state) => state.mode === "guided");
  const [isSplit, setSplit] = useState(false);
  const rename = doubleRenameOf(file, files);
  const type = conflictOf(file);
  // A text that only one side has is not a problem of format: the type already says what happened.
  const reason = content.type === "text" ? type : content.type;
  const values = { ours: names.ours.short, theirs: names.theirs.short };
  return (
    <>
      <FileHeader repoId={repoId} file={file} names={names} isText={false} />
      <div className="@container min-h-0 flex-1 overflow-auto p-pad">
        <div className="mx-auto max-w-[1040px]">
          <h3 className="text-balance font-semibold text-lg">{describe(file, names)}</h3>
          <p className="mt-1 max-w-[75ch] text-pretty text-muted">{t(`why.${reason}`, values)}</p>
          {rename && !isSplit ? (
            <DoubleRenameCards {...props} rename={rename} />
          ) : (
            <Cards>
              {sides.map((side) => (
                <VersionCard key={side} side={side} {...props} />
              ))}
            </Cards>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {rename && (
              <Button variant="ghost" size="sm" onClick={() => setSplit(!isSplit)}>
                {t(isSplit ? "rename.together" : "rename.apart")}
              </Button>
            )}
            {file.base && (file.ours || file.theirs) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void takeSide(repoId, [file.path], "base", t("name.original"))}
              >
                {t("version.takeBase")}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => void acceptAsIs(repoId, [file.path])}>
              {t(content.type === "submodule" ? "version.acceptSubmodule" : "version.accept")}
            </Button>
          </div>
          {isGuided && (
            <p className="mt-1.5 max-w-[75ch] text-pretty text-muted text-sm">
              {t(content.type === "submodule" ? "version.acceptSubmoduleHelp" : "version.acceptHelp")}
            </p>
          )}
        </div>
      </div>
    </>
  );
}

const Cards = ({ children }: { children: ReactNode }) => (
  <div className="mt-4 grid grid-cols-1 gap-3 @min-[560px]:grid-cols-2">{children}</div>
);

interface CardProps extends FileResolverProps {
  side: Side;
  action: string;
  outcome: string;
  isRemoval?: boolean;
  onTake: () => void;
  children?: ReactNode;
}

function Card({ side, info, names, action, outcome, isRemoval, onTake, children }: CardProps) {
  return (
    <section
      aria-label={names[side].full}
      className="flex min-w-0 flex-col overflow-hidden rounded-panel border border-line bg-surface"
    >
      <SideTitle
        side={side}
        info={info}
        names={names}
        withRole
        className={cn("px-3.5 py-2.5 compact:px-2.5 compact:py-1.5", sideClass[side].soft)}
      />
      <div className="flex min-h-24 flex-1 flex-col">{children}</div>
      <div className="flex flex-col gap-2 border-line border-t p-3.5 compact:p-2.5">
        <p className="text-pretty text-sm">{outcome}</p>
        <Button
          variant={isRemoval ? "secondary" : "primary"}
          className={cn("mt-auto whitespace-normal", isRemoval && "text-danger")}
          onClick={onTake}
        >
          {action}
        </Button>
      </div>
    </section>
  );
}

function VersionCard(props: FileResolverProps & { content: ConflictContent; side: Side }) {
  const { repoId, file, names, side, content } = props;
  const { t } = useTranslation("conflicts");
  const outcome = outcomeOf(file, side);
  const target = content.type === "symlink" ? (content[side] ?? "") : "";
  const values = {
    name: names[side].short,
    file: fileName(file.path),
    target: displayPath(target),
    commit: file[side]?.oid.slice(0, 8) ?? "",
  };
  return (
    <Card
      {...props}
      action={t(`take.${outcome}`, values)}
      outcome={t(`outcome.${outcome}`, values)}
      isRemoval={outcome === "deleteFile"}
      onTake={() => void takeSide(repoId, [file.path], side, names[side].short)}
    >
      <Preview repoId={repoId} file={file} side={side} content={content} />
    </Card>
  );
}

function DoubleRenameCards(props: FileResolverProps & { rename: DoubleRename }) {
  const { repoId, names, rename } = props;
  const { t } = useTranslation("conflicts");
  return (
    <Cards>
      {sides.map((side) => {
        const name = displayPath(rename.names[side]);
        const other = displayPath(rename.names[side === "ours" ? "theirs" : "ours"]);
        return (
          <Card
            key={side}
            {...props}
            side={side}
            action={t("rename.take", { file: fileName(rename.names[side]) })}
            outcome={t("rename.outcome", { file: name, other })}
            onTake={() => void takeSide(repoId, rename.paths, side, names[side].short)}
          >
            <dl className="flex flex-1 flex-col justify-center gap-1 p-3.5">
              {rename.oldName && (
                <dd className="select-text break-all text-muted line-through">
                  {displayPath(rename.oldName)}
                </dd>
              )}
              <dd className="select-text break-all font-medium">{name}</dd>
            </dl>
          </Card>
        );
      })}
    </Cards>
  );
}

interface PreviewProps {
  repoId: RepoId;
  file: ConflictedFile;
  side: Side;
  content: ConflictContent;
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="m-auto max-w-[40ch] text-pretty p-4 text-center text-muted">{children}</p>
);

function Preview({ repoId, file, side, content }: PreviewProps) {
  const { t } = useTranslation("conflicts");
  const version = file[side];
  if (!version) return <Note>{t("preview.absent")}</Note>;
  switch (content.type) {
    case "text": {
      const text = content[side];
      if (text === null) return <Note>{t("preview.absent")}</Note>;
      return (
        <div className="h-56 compact:h-44">
          <Suspense fallback={<SkeletonRows count={4} />}>
            <TextPreview text={text} original={content.base} label={file.path} />
          </Suspense>
        </div>
      );
    }
    case "symlink":
      return (
        <Note>
          {t("preview.link")}
          <code className="mt-1 block select-text break-all text-fg">{displayPath(content[side] ?? "")}</code>
        </Note>
      );
    case "submodule":
      return (
        <Note>
          {t("preview.commit")}
          <code className="mt-1 block select-text break-all text-fg">{version.oid}</code>
        </Note>
      );
    case "tooLarge":
      return <Note>{t("preview.tooLarge")}</Note>;
    case "binary": {
      const type = imageType(file.path);
      return type ? (
        <ImagePreview repoId={repoId} file={file} side={side} type={type} />
      ) : (
        <Note>{t("preview.none")}</Note>
      );
    }
  }
}

function ImagePreview({
  repoId,
  file,
  side,
  type,
}: Pick<PreviewProps, "repoId" | "file" | "side"> & { type: string }) {
  const { t, i18n } = useTranslation("conflicts");
  const { data, error } = useRepoQuery(repoId, "status", ["conflict-version", file.path, side], () =>
    readConflictVersion(repoId, file.path, side),
  );
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<{ width: number; height: number } | "broken" | null>(null);
  useEffect(() => {
    if (!data) return;
    const created = URL.createObjectURL(new Blob([data], { type }));
    setUrl(created);
    setState(null);
    return () => URL.revokeObjectURL(created);
  }, [data, type]);
  if (error || state === "broken") return <Note>{t("preview.broken")}</Note>;
  if (!data || !url) return <SkeletonRows count={3} />;
  const size = new Intl.NumberFormat(i18n.language, {
    style: "unit",
    unit: "kilobyte",
    maximumFractionDigits: 1,
  }).format(data.byteLength / 1000);
  return (
    <figure className="flex min-h-0 flex-1 flex-col">
      {/* A checkered background shows what is transparent. */}
      <div className="flex h-52 items-center justify-center bg-[repeating-conic-gradient(var(--sunken)_0_25%,var(--surface)_0_50%)] bg-[length:16px_16px] p-3 compact:h-40">
        <img
          src={url}
          alt={t("preview.alt", { file: fileName(file.path) })}
          className="max-h-full max-w-full object-contain"
          onLoad={({ currentTarget }) =>
            setState({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })
          }
          onError={() => setState("broken")}
        />
      </div>
      <figcaption className="tabular px-3.5 py-1.5 text-center text-muted text-sm">
        {state && `${state.width} × ${state.height}, `}
        {size}
      </figcaption>
    </figure>
  );
}
