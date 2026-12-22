import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DiffComment } from "@/bindings/forge/DiffComment";
import type { PullRequest } from "@/bindings/forge/PullRequest";
import type { PullRequestRange } from "@/bindings/PullRequestRange";
import { ErrorState, Progress, SkeletonRows, toast } from "@/components";
import type { LineAnchorKey } from "@/components/diff";
import { type LineNotes, RevisionFiles } from "@/components/files";
import { Composer, type Hosted, runOnPlatform } from "@/components/forge";
import { commentLine, listPullThreads, usePlace } from "@/ipc/forge";
import { useDiffFiles } from "@/ipc/history";
import { downloadPull } from "./actions";
import { baseOf } from "./Conversation";
import { anchorOf, linesAt } from "./model";
import { Thread } from "./Thread";

/** The changes of a pull request, compared here once git has downloaded its commits. */
export function PullFiles({ hosted, pull, path }: { hosted: Hosted; pull: PullRequest; path?: string }) {
  const { t } = useTranslation("pulls");
  const { data, error, refetch } = usePlace(
    hosted,
    ["ranges", hosted.repoId, pull.number, pull.headSha, pull.baseSha],
    () => downloadPull(hosted, pull, crypto.randomUUID()),
    // The same two commits always give the same changes.
    { staleTime: Number.POSITIVE_INFINITY },
  );
  if (data) return <Files hosted={hosted} pull={pull} range={data} path={path} />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  return (
    <div className="p-pad">
      <p className="mb-2 text-muted text-sm">{t("files.downloading")}</p>
      <Progress value={null} label={t("files.downloading")} />
    </div>
  );
}

function Files({
  hosted,
  pull,
  range: { base, head },
  path,
}: {
  hosted: Hosted;
  pull: PullRequest;
  range: PullRequestRange;
  path: string | undefined;
}) {
  const { t } = useTranslation("pulls");
  const { repoId } = hosted;
  const { number, state } = pull;
  const target = useMemo(() => ({ type: "revisions" as const, from: base, to: head }), [base, head]);
  const files = useDiffFiles(repoId, target);
  const threads = usePlace(hosted, ["pulls", number, "threads"], (place) => listPullThreads(place, number));
  const [writing, setWriting] = useState<Omit<DiffComment, "body"> | null>(null);
  const page = baseOf(pull);

  if (files.error) return <ErrorState error={files.error} onRetry={() => void files.refetch()} />;
  if (!files.data) return <SkeletonRows />;

  const send = async (body: string) => {
    if (!writing) return false;
    const sent = await runOnPlatform({
      place: hosted,
      title: t("comment.sending"),
      run: async () => {
        await commentLine(hosted, number, { ...writing, body });
        return true;
      },
      reads: [["pulls", number, "threads"]],
    });
    if (sent) setWriting(null);
    return sent === true;
  };
  const about = (file: string) => (threads.data?.items ?? []).filter((thread) => thread.path === file);
  const notesOf = (file: { path: string; originalPath: string | null }): LineNotes => {
    const annotations = new Map<LineAnchorKey, ReactNode>();
    const add = (key: LineAnchorKey | null, id: string, note: ReactNode) => {
      if (key === null) return;
      annotations.set(
        key,
        <>
          {annotations.get(key)}
          <div key={id} className="max-w-3xl p-2">
            {note}
          </div>
        </>,
      );
    };
    for (const thread of about(file.path)) {
      add(
        anchorOf(thread),
        thread.id,
        <Thread hosted={hosted} number={number} thread={thread} base={page} />,
      );
    }
    if (writing?.path === file.path) {
      add(
        anchorOf(writing),
        "new",
        <Composer
          autoFocus
          rows={3}
          draftKey={`${hosted.accountId}/${number}/${file.path}/${anchorOf(writing)}`}
          base={page}
          label={t("line.label")}
          submitLabel={t("line.send")}
          send={send}
          onCancel={() => setWriting(null)}
        />,
      );
    }
    return {
      annotations,
      onAddComment:
        state === "open"
          ? (anchor, diff) => {
              const lines = linesAt(diff, anchor);
              if (lines) setWriting({ path: file.path, oldPath: file.originalPath, ...lines });
              else toast({ title: t("line.outside"), description: t("line.outsideHelp") });
            }
          : undefined,
    };
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <RevisionFiles
        repoId={repoId}
        initialPath={path}
        files={files.data.map((file) => {
          const count = about(file.path).length;
          return { file, target, sha: head, note: count > 0 ? t("files.discussions", { count }) : undefined };
        })}
        notesOf={notesOf}
      />
    </div>
  );
}
