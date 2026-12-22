import { Pencil, StickyNote, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@/components";
import type { Slots, Targets } from "@/extensions";
import { useAnnotated, useNamespaces, useNote } from "@/ipc/notes";
import type { RepoId } from "@/ipc/types";
import { dropNote, openNote } from "./actions";
import { shortName } from "./namespaces";

/** The notes of a commit, in its details. Nothing for the others, which are nearly all. */
export function CommitNotes({ repoId, commit }: Slots["history.commit"]) {
  const { data } = useAnnotated(repoId);
  return data?.[commit.sha]?.map((namespace) => (
    <Note
      key={namespace}
      repoId={repoId}
      namespace={namespace}
      object={commit.sha}
      subject={commit.subject}
    />
  ));
}

function Note({
  repoId,
  namespace,
  object,
  subject,
}: {
  repoId: RepoId;
  namespace: string;
  object: string;
  subject: string;
}) {
  const { t } = useTranslation("notes");
  const { data } = useNote(repoId, namespace, object);
  const defaultRef = useNamespaces(repoId).data?.defaultRef;
  if (!data) return null;
  return (
    <section
      aria-label={t("note")}
      className="flex w-full items-start gap-2 rounded-control bg-modified-soft py-1.5 pr-1.5 pl-3"
    >
      <StickyNote className="mt-1 size-4 shrink-0 text-modified" aria-hidden />
      <div className="min-w-0 flex-1 py-0.5">
        {namespace !== defaultRef && (
          <p className="font-medium text-modified text-sm">{shortName(namespace)}</p>
        )}
        <p className="max-h-40 select-text overflow-y-auto whitespace-pre-wrap break-words">{data.trim()}</p>
      </div>
      <IconButton
        size="sm"
        icon={Pencil}
        label={t("edit")}
        onClick={() => void openNote(repoId, object, subject, namespace)}
      />
      <IconButton
        size="sm"
        icon={Trash2}
        label={t("remove")}
        onClick={() => void dropNote(repoId, namespace, object)}
      />
    </section>
  );
}

/** Marks the commits that have a note. */
export function NoteMark({ target: { repoId, commits } }: { target: Targets["commit"] }) {
  const { t } = useTranslation("notes");
  const { data } = useAnnotated(repoId);
  const [commit] = commits;
  if (!commit || !data?.[commit.sha]) return null;
  return (
    <span title={t("hasNote")} className="shrink-0 text-modified">
      <StickyNote className="size-3.5" aria-hidden />
      <span className="sr-only">{t("hasNote")}</span>
    </span>
  );
}
