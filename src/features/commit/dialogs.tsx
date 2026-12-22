import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Commit } from "@/bindings/Commit";
import type { LogQuery } from "@/bindings/LogQuery";
import {
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorState,
  Explain,
  RelativeTime,
  SearchInput,
  Segmented,
  Sha,
  SkeletonRows,
  useDialogHandle,
  VirtualList,
} from "@/components";
import { guard } from "@/extensions/actions";
import { useRecentMessages } from "@/ipc/commit";
import { useLog } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { startCorrection } from "./aim";
import { splitMessage } from "./message";
import type { Aim } from "./store";
import { updateDraft } from "./store";

const matches = (text: string, filter: string) => {
  const own = text.toLocaleLowerCase();
  return filter
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((word) => own.includes(word));
};

/** Takes the message of a previous commit as a starting point. */
export function RecentMessagesDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("commit");
  const { open, close } = useDialogHandle();
  const [filter, setFilter] = useState("");
  const [onlyMine, setOnlyMine] = useState(true);
  const { data, error, isPending } = useRecentMessages(repoId, 100, onlyMine);
  const messages = (data ?? []).filter((message) => matches(message, filter));
  const choose = (message: string) => {
    updateDraft(repoId, splitMessage(message));
    close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("recent.title")}
      size="lg"
      flush
      footer={
        <Checkbox
          className="mr-auto"
          checked={onlyMine}
          onCheckedChange={setOnlyMine}
          label={t("recent.onlyMine")}
        />
      }
    >
      <div className="flex h-[min(460px,60vh)] flex-col">
        <div className="shrink-0 px-6 pb-3 compact:px-4">
          <SearchInput label={t("recent.filter")} value={filter} onValueChange={setFilter} />
        </div>
        {error ? (
          <ErrorState error={error} />
        ) : isPending ? (
          <SkeletonRows />
        ) : (
          <VirtualList
            items={messages}
            getKey={(message) => message}
            label={t("recent.title")}
            onActivate={choose}
            className="border-line border-t"
            rowClassName="cursor-pointer"
            empty={<EmptyState title={t("recent.empty")} />}
            renderRow={(message) => {
              const { summary, description } = splitMessage(message);
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents: Enter chooses in the list
                // biome-ignore lint/a11y/noStaticElementInteractions: the list is the control
                <span
                  title={message}
                  className="flex min-w-0 flex-1 items-center gap-3 self-stretch"
                  onClick={() => choose(message)}
                >
                  <span className="max-w-full shrink-0 truncate">{summary}</span>
                  <span className="min-w-0 truncate text-sm text-subtle">{description}</span>
                </span>
              );
            }}
          />
        )}
      </div>
    </Dialog>
  );
}

type How = Extract<Aim, { type: "older" }>["how"];
export const corrections: readonly How[] = ["fixup", "squash", "rewrite"];

const currentBranch: LogQuery = { scope: { type: "head" }, filter: { merges: false } };

/** Chooses the commit to correct, and what the correction is about. */
export function CorrectCommitDialog({
  repoId,
  commit,
}: {
  repoId: RepoId;
  commit?: Pick<Commit, "oid" | "subject">;
}) {
  const { t } = useTranslation("commit");
  const { open, close } = useDialogHandle();
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState(commit ?? null);
  const [how, setHow] = useState<How>("fixup");
  const { data, error, isPending, hasNextPage, fetchNextPage } = useLog(repoId, currentBranch);
  const commits = (data?.pages ?? [])
    .flatMap((page) => page.rows.map((row) => row.commit))
    .filter((item) => matches(`${item.subject} ${item.oid}`, filter));
  const submit = (target = selected) => {
    if (!target) return;
    close();
    void guard(repoId, () => startCorrection(repoId, { oid: target.oid, subject: target.subject }, how));
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("correct.title")}
      description={commit?.subject}
      size={commit ? "md" : "lg"}
      onSubmit={() => submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!selected}>
            {t("correct.action")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("correct.guidance")}</Explain>
        <div>
          <Segmented<How>
            label={t("correct.how")}
            value={how}
            onValueChange={setHow}
            options={corrections.map((value) => ({ value, label: t(`correct.${value}`) }))}
          />
          <p className="mt-1.5 text-pretty text-muted text-sm">{t(`correct.${how}Help`)}</p>
        </div>
        {!commit && (
          <div className="flex h-[min(340px,44vh)] flex-col">
            <SearchInput
              className="mb-2 shrink-0"
              label={t("correct.filter")}
              value={filter}
              onValueChange={setFilter}
            />
            {error ? (
              <ErrorState error={error} />
            ) : isPending ? (
              <SkeletonRows />
            ) : (
              <VirtualList
                items={commits}
                getKey={(item) => item.oid}
                label={t("correct.commits")}
                className="rounded-control border border-line"
                selectedKeys={selected ? [selected.oid] : []}
                onSelectionChange={(_, key) => setSelected(commits.find((item) => item.oid === key) ?? null)}
                onActivate={submit}
                onEndReached={() => hasNextPage && void fetchNextPage()}
                empty={<EmptyState title={t("correct.empty")} />}
                renderRow={(item) => (
                  <>
                    <span className="min-w-0 flex-1 truncate">{item.subject}</span>
                    <Sha value={item.oid} />
                    <RelativeTime
                      value={new Date(item.committer.time * 1000).toISOString()}
                      className="w-24 shrink-0 text-right text-sm text-subtle"
                    />
                  </>
                )}
              />
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
