import { Check } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotesConflict } from "@/bindings/NotesConflict";
import {
  Badge,
  Banner,
  Button,
  PanelHeader,
  Sha,
  SplitView,
  TextFileEditor,
  VirtualList,
} from "@/components";
import { runOperation } from "@/extensions";
import { useCommit } from "@/ipc/history";
import { resolveNote } from "@/ipc/notes";
import type { RepoId } from "@/ipc/types";
import { abandonMerge, finishMerge } from "./actions";
import { isUnresolved } from "./namespaces";

/** A merge of notes that waits for decisions: one text for each note that both sides changed. */
export function MergeInProgress({
  repoId,
  conflicts,
}: {
  repoId: RepoId;
  conflicts: readonly NotesConflict[];
}) {
  const { t } = useTranslation("notes");
  const [selected, setSelected] = useState<string | null>(null);
  const left = conflicts.filter(({ content }) => isUnresolved(content));
  const current = conflicts.find(({ object }) => object === selected) ?? left[0] ?? conflicts[0];
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <Banner
        tone={left.length > 0 ? "warning" : "success"}
        title={left.length > 0 ? t("merge.left", { count: left.length }) : t("merge.ready")}
        actions={
          <>
            <Button
              size="sm"
              onClick={() =>
                void abandonMerge(
                  repoId,
                  conflicts.map(({ object }) => object),
                )
              }
            >
              {t("merge.abort")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={Check}
              disabled={left.length > 0}
              onClick={() => void finishMerge(repoId)}
            >
              {t("merge.finish")}
            </Button>
          </>
        }
      >
        {t("merge.leftHelp")}
      </Banner>
      <div className="min-h-0 flex-1">
        <SplitView
          id="notes.merge"
          list={
            <VirtualList
              className="min-h-0 flex-1"
              label={t("merge.list")}
              items={conflicts}
              getKey={({ object }) => object}
              selectedKeys={current ? [current.object] : []}
              onSelectionChange={(_, key) => setSelected(key)}
              renderRow={(conflict) => <Row repoId={repoId} conflict={conflict} />}
            />
          }
        >
          {current && (
            <>
              <PanelHeader title={t("note")} meta={<Sha value={current.object} />} />
              <TextFileEditor
                key={current.object}
                draftKey={`note:${repoId}:${current.object}`}
                saved={current.content}
                label={t("text")}
                saveLabel={t("merge.keep")}
                onSave={async (content) => {
                  const isDone = await runOperation({
                    repoId,
                    title: t("changing"),
                    run: async () => {
                      await resolveNote(repoId, current.object, content);
                      return true;
                    },
                    refresh: ["refs"],
                  });
                  return isDone === true;
                }}
              />
            </>
          )}
        </SplitView>
      </div>
    </div>
  );
}

function Row({ repoId, conflict }: { repoId: RepoId; conflict: NotesConflict }) {
  const { t } = useTranslation("notes");
  const { data } = useCommit(repoId, conflict.object);
  const isOpen = isUnresolved(conflict.content);
  return (
    <>
      <span className="min-w-0 flex-1 truncate">{data?.commit.subject ?? conflict.object.slice(0, 12)}</span>
      <Badge tone={isOpen ? "conflict" : "added"}>{t(isOpen ? "merge.undecided" : "merge.decided")}</Badge>
    </>
  );
}
