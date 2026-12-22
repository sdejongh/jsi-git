import {
  Copy,
  Eraser,
  GitMerge,
  History,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Plus,
  StickyNote,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { NoteRef } from "@/bindings/NoteRef";
import {
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  openDialog,
  PanelHeader,
  Select,
  Sha,
  SkeletonRows,
  SplitView,
  VirtualList,
} from "@/components";
import { openCommit } from "@/components/refs";
import type { ViewProps } from "@/extensions";
import { useCommit } from "@/ipc/history";
import { useNamespaces, useNote, useNotes, useNotesConflicts } from "@/ipc/notes";
import { useRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { dropNote, forgetOrphans, openNote } from "./actions";
import { CopyDialog } from "./CopyDialog";
import { MergeDialog } from "./MergeDialog";
import { MergeInProgress } from "./MergeInProgress";
import { NoteDialog } from "./NoteDialog";
import { choices, shortName } from "./namespaces";

/** All the notes of a repository, list by list. */
export default function NotesView({ repoId }: ViewProps) {
  const { data: conflicts } = useNotesConflicts(repoId);
  if (conflicts && conflicts.length > 0) {
    return <MergeInProgress key={repoId} repoId={repoId} conflicts={conflicts} />;
  }
  return <Notes key={repoId} repoId={repoId} />;
}

function Notes({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("notes");
  const head = useRepository(repoId)?.headSha;
  const { data: namespaces, error, refetch } = useNamespaces(repoId);
  const [chosen, setChosen] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const all = namespaces ? choices(namespaces) : [];
  const namespace = all.find((name) => name === chosen) ?? all[0];
  const notes = useNotes(repoId, namespace).data;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!namespaces || !namespace || !notes) return <SkeletonRows />;
  const add = (
    <Button
      size="sm"
      variant={notes.length === 0 ? "primary" : "secondary"}
      icon={Plus}
      disabled={!head}
      onClick={() => head && void openNote(repoId, head, t("current"), namespace)}
    >
      {t("addToCurrent")}
    </Button>
  );
  if (namespaces.refs.length === 0) {
    return (
      <EmptyState
        icon={StickyNote}
        title={t("none")}
        description={t("purpose")}
        guidance={t("how")}
        actions={add}
      />
    );
  }
  const sources = namespaces.refs.filter((name) => name !== namespace);
  const current = notes.find(({ object }) => object === selected);
  return (
    <SplitView
      id="notes"
      list={
        <>
          <PanelHeader
            title={t("title")}
            actions={
              <>
                <Select
                  className="w-40"
                  size="sm"
                  label={t("list.label")}
                  value={namespace}
                  onValueChange={setChosen}
                  options={all.map((value) => ({ value, label: shortName(value) }))}
                />
                <Menu
                  align="end"
                  trigger={<IconButton size="sm" icon={MoreHorizontal} label={t("more")} />}
                  entries={[
                    {
                      id: "merge",
                      label: t("merge.open"),
                      icon: GitMerge,
                      disabled: sources.length === 0,
                      onSelect: () =>
                        void openDialog(
                          <MergeDialog repoId={repoId} namespace={namespace} sources={sources} />,
                        ),
                    },
                    {
                      id: "prune",
                      label: t("prune"),
                      icon: Eraser,
                      onSelect: () => void forgetOrphans(repoId, namespace),
                    },
                  ]}
                />
              </>
            }
          />
          <VirtualList
            className="min-h-0 flex-1"
            label={t("notes")}
            items={notes}
            getKey={({ object }) => object}
            rowHeight={48}
            selectedKeys={current ? [current.object] : []}
            onSelectionChange={(_, key) => setSelected(key)}
            onActivate={({ object }) => openCommit(repoId, object)}
            onDelete={([note]) => note && void dropNote(repoId, namespace, note.object)}
            empty={<EmptyState title={t("emptyList")} actions={add} />}
            renderRow={(note) => <Row repoId={repoId} namespace={namespace} note={note} />}
          />
          {notes.length > 0 && <div className="shrink-0 border-line border-t p-2">{add}</div>}
        </>
      }
    >
      {current ? (
        <Detail repoId={repoId} namespace={namespace} object={current.object} />
      ) : (
        <EmptyState icon={StickyNote} title={t("choose")} description={t("notSent")} />
      )}
    </SplitView>
  );
}

function Row({ repoId, namespace, note }: { repoId: RepoId; namespace: string; note: NoteRef }) {
  const { t } = useTranslation("notes");
  const { data: commit, error } = useCommit(repoId, note.object);
  const { data: text } = useNote(repoId, namespace, note.object);
  return (
    <>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate">{commit?.commit.subject ?? (error ? t("notCommit") : "…")}</span>
        <span className="block truncate text-muted text-sm">{text?.trim().split("\n")[0]}</span>
      </span>
      <Sha value={note.object} className="ml-3 text-xs" />
    </>
  );
}

function Detail({ repoId, namespace, object }: { repoId: RepoId; namespace: string; object: string }) {
  const { t } = useTranslation("notes");
  const { data: text, error, refetch } = useNote(repoId, namespace, object);
  const { data: commit } = useCommit(repoId, object);
  const subject = commit?.commit.subject;
  return (
    <>
      <PanelHeader
        title={t("note")}
        meta={<Sha value={object} />}
        actions={
          <>
            <Button size="sm" icon={Pencil} onClick={() => void openNote(repoId, object, subject, namespace)}>
              {t("change")}
            </Button>
            <Menu
              align="end"
              trigger={<IconButton size="sm" icon={MoreHorizontal} label={t("more")} />}
              entries={[
                {
                  id: "append",
                  label: t("addParagraph"),
                  icon: MessageSquarePlus,
                  onSelect: () =>
                    void openDialog(
                      <NoteDialog
                        adds
                        repoId={repoId}
                        object={object}
                        subject={subject}
                        namespace={namespace}
                      />,
                    ),
                },
                {
                  id: "copy",
                  label: t("copy.open"),
                  icon: Copy,
                  onSelect: () =>
                    void openDialog(<CopyDialog repoId={repoId} namespace={namespace} object={object} />),
                },
                {
                  id: "remove",
                  label: t("remove"),
                  icon: Trash2,
                  danger: true,
                  onSelect: () => void dropNote(repoId, namespace, object),
                },
              ]}
            />
          </>
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-pad">
          {subject && (
            <div className="mb-4 flex flex-wrap items-center gap-3 border-line border-b pb-3">
              <p className="min-w-0 flex-1 basis-48 text-pretty font-medium">{subject}</p>
              <Button size="sm" icon={History} onClick={() => openCommit(repoId, object)}>
                {t("openCommit")}
              </Button>
            </div>
          )}
          <p className="max-w-[80ch] select-text whitespace-pre-wrap break-words">{text?.trim()}</p>
        </div>
      )}
    </>
  );
}
