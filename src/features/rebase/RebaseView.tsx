import { useEffect } from "react";
import { ErrorState, SkeletonRows } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRebaseState } from "@/ipc/conflict";
import { useRepository } from "@/ipc/repo";
import { useDraft, useDrafts } from "@/sequencer/draft";
import { DraftEditor } from "./DraftEditor";
import { ProgressView } from "./ProgressView";
import { StartForm } from "./StartForm";

/** A rebase in progress, the plan of the next one, or the choice of what to rebase. */
export default function RebaseView({ repoId, params }: ViewProps) {
  const repo = useRepository(repoId);
  const isRebasing = repo?.operation?.kind === "rebase";
  const { data, error, refetch } = useRebaseState(repoId, isRebasing);
  const draft = useDraft(repoId);
  // The steps left from one rebase say nothing about the next one.
  useEffect(() => {
    if (!isRebasing) useDrafts.getState().close(`todo:${repoId}`);
  }, [isRebasing, repoId]);
  if (!repo) return null;
  if (isRebasing) {
    if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
    return data ? <ProgressView repo={repo} state={data} /> : <SkeletonRows />;
  }
  if (draft) return <DraftEditor repo={repo} draft={draft} />;
  return <StartForm repo={repo} onto={typeof params.onto === "string" ? params.onto : undefined} />;
}
