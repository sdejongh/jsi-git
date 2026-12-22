import { FileQuestion, History } from "lucide-react";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import type { ConflictDetail } from "@/bindings/ConflictDetail";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import { Button, EmptyState, ErrorState, SkeletonRows } from "@/components";
import { useConflict, useRerereStatus } from "@/ipc/conflict";
import type { RepoId } from "@/ipc/types";
import { acceptAsIs, forgetRemembered, restore } from "./actions";
import type { TextConflictDetail } from "./editor/session";
import { FileHeader } from "./FileHeader";
import { isThreeWay } from "./model/regions";
import type { OperationInfo } from "./model/sides";
import type { SideNames } from "./names";
import { SideResolver } from "./SideResolver";

const TextResolver = lazy(() => import("./editor/TextResolver"));

export interface FileResolverProps {
  repoId: RepoId;
  file: ConflictedFile;
  /** All the files still in conflict, for those that go together. */
  files: readonly ConflictedFile[];
  info: OperationInfo;
  names: SideNames;
  /** Identifies this stop of the operation. */
  step: string;
}

/** Picks the right way to resolve a file: its text conflict by conflict, or one version as a whole. */
export function FileResolver(props: FileResolverProps) {
  const { repoId, file, names } = props;
  const { data, error, refetch } = useConflict(repoId, file.path);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) {
    return (
      <>
        <FileHeader repoId={repoId} file={file} names={names} isText={false} />
        <SkeletonRows />
      </>
    );
  }
  const { content } = data;
  if (!isThreeWay(content)) return <SideResolver {...props} content={content} />;
  if (!content.regions.some((region) => region.type === "conflict")) {
    return <NothingLeft {...props} detail={data} />;
  }
  return (
    <Suspense fallback={<SkeletonRows />}>
      <TextResolver key={file.path} {...props} detail={data as TextConflictDetail} />
    </Suspense>
  );
}

/** The markers are gone: resolved with another program, or again by git from memory. */
function NothingLeft({ repoId, file, names, detail }: FileResolverProps & { detail: ConflictDetail }) {
  const { t } = useTranslation("conflicts");
  const { data: rerere } = useRerereStatus(repoId);
  const isRemembered = rerere?.isEnabled === true && rerere.recording.includes(file.path);
  const isMissing = detail.content.type === "text" && detail.content.worktree === null;
  const reason = isMissing ? "missing" : isRemembered ? "remembered" : "elsewhere";
  return (
    <>
      <FileHeader repoId={repoId} file={file} names={names} isText />
      <div className="min-h-0 flex-1 overflow-auto">
        <EmptyState
          className="h-auto min-h-full"
          icon={reason === "remembered" ? History : FileQuestion}
          title={t(`nothingLeft.${reason}.title`)}
          description={t(`nothingLeft.${reason}.help`)}
          actions={
            <>
              {reason === "remembered" ? (
                <Button onClick={() => void forgetRemembered(repoId, [file.path], true)}>
                  {t("nothingLeft.remembered.forget")}
                </Button>
              ) : (
                <Button onClick={() => void restore(repoId, [file.path])}>{t("resolved.reopen")}</Button>
              )}
              <Button variant="primary" onClick={() => void acceptAsIs(repoId, [file.path])}>
                {t(isMissing ? "nothingLeft.missing.accept" : "nothingLeft.accept")}
              </Button>
            </>
          }
        />
      </div>
      {detail.content.type === "text" && detail.content.worktree !== null && (
        <Suspense>
          <div className="min-h-0 flex-[2] border-line border-t bg-surface">
            <TextPreview text={detail.content.worktree} original={detail.content.base} label={file.path} />
          </div>
        </Suspense>
      )}
    </>
  );
}

const TextPreview = lazy(() => import("./editor/TextPreview"));
