import { CheckCheck, FileCode2, Reply, RotateCcw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ReviewThread } from "@/bindings/forge/ReviewThread";
import { Badge, Button } from "@/components";
import { CommentCard, Composer, type Hosted, runOnPlatform } from "@/components/forge";
import { replyToThread, resolveThread } from "@/ipc/forge";

/** A discussion on a line, or about the whole. */
export function Thread({
  hosted,
  number,
  thread,
  base,
  onShowFile,
}: {
  hosted: Hosted;
  number: number;
  thread: ReviewThread;
  base: string;
  /** Without it, the discussion is already next to its line. */
  onShowFile?: (path: string) => void;
}) {
  const { t } = useTranslation("pulls");
  const { id, resolved, path, newLine, oldLine, comments } = thread;
  const [replying, setReplying] = useState(false);
  // What is settled is folded, until someone looks at it.
  const [open, setOpen] = useState(resolved !== true);
  const [first, ...others] = comments;
  if (!first) return null;
  const canResolve = hosted.account.capabilities.resolveThreads && resolved !== null;
  const reads = [["pulls", number, "threads"]];
  const reply = async (body: string) => {
    const sent = await runOnPlatform({
      place: hosted,
      title: t("comment.sending"),
      run: async () => {
        await replyToThread(hosted, number, id, body);
        return true;
      },
      reads,
    });
    if (sent) setReplying(false);
    return sent === true;
  };
  const settle = async () => {
    const done = await runOnPlatform({
      place: hosted,
      title: t(resolved ? "thread.unresolving" : "thread.resolving"),
      run: async () => {
        await resolveThread(hosted, number, id, !resolved);
        return true;
      },
      reads,
    });
    if (done) setOpen(resolved === true);
  };
  if (path === null && !canResolve) return <CommentCard comment={first} base={base} />;
  return (
    <section
      className="rounded-panel border border-line bg-surface p-2"
      aria-label={t("thread.label", { path })}
    >
      <div className="flex flex-wrap items-center gap-2 px-1 pb-1.5 text-sm">
        {path !== null && onShowFile && (
          <button
            type="button"
            onClick={() => onShowFile(path)}
            title={t("thread.show")}
            className="inline-flex min-w-0 items-center gap-1.5 text-accent-text hover:underline"
          >
            <FileCode2 className="size-icon shrink-0" aria-hidden />
            <code className="truncate">
              {path}
              {(newLine ?? oldLine) !== null && `:${newLine ?? oldLine}`}
            </code>
          </button>
        )}
        {resolved && (
          <Badge tone="added" icon={CheckCheck}>
            {t("thread.resolved")}
          </Badge>
        )}
        {resolved && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="ml-auto rounded px-1 text-muted underline underline-offset-2 hover:text-fg"
          >
            {t(open ? "thread.hide" : "thread.reveal", { count: comments.length })}
          </button>
        )}
      </div>
      {open && (
        <div className="flex flex-col gap-2">
          <CommentCard comment={first} base={base} />
          {others.map((comment) => (
            <CommentCard key={comment.id} comment={comment} base={base} className="ml-5 compact:ml-3" />
          ))}
          {replying ? (
            <Composer
              autoFocus
              rows={3}
              draftKey={`${hosted.accountId}/${number}/${id}`}
              base={base}
              label={t("thread.replyLabel")}
              submitLabel={t("thread.reply")}
              send={reply}
              onCancel={() => setReplying(false)}
            />
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" icon={Reply} onClick={() => setReplying(true)}>
                {t("thread.reply")}
              </Button>
              {canResolve && (
                <Button size="sm" icon={resolved ? RotateCcw : CheckCheck} onClick={() => void settle()}>
                  {t(resolved ? "thread.unresolve" : "thread.resolve")}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
