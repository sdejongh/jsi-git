import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Dialog,
  Disclosure,
  Explain,
  Field,
  Input,
  Select,
  SkeletonRows,
  Textarea,
  useDialogHandle,
} from "@/components";
import { useNamespaces, useNote } from "@/ipc/notes";
import type { RepoId } from "@/ipc/types";
import { extendNote, writeNote } from "./actions";
import { choices, fullName, isName, shortName } from "./namespaces";

const other = "";

/** Writes or changes the note of a commit, or adds a paragraph to it. */
export function NoteDialog({
  repoId,
  object,
  subject,
  namespace: initial,
  adds = false,
}: {
  repoId: RepoId;
  object: string;
  subject?: string;
  namespace?: string;
  /** Adds a paragraph instead of changing the text. */
  adds?: boolean;
}) {
  const { t } = useTranslation("notes");
  const { open, close } = useDialogHandle();
  const namespaces = useNamespaces(repoId).data;
  const [chosen, setChosen] = useState<string | null>(initial ?? null);
  const [name, setName] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [isChecked, setChecked] = useState(false);
  const isOther = chosen === other;
  const wanted = name.trim();
  const namespace = isOther ? fullName(wanted) : (chosen ?? namespaces?.defaultRef);
  const isNameWrong = isOther && !isName(wanted);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      size="lg"
      title={t(adds ? "addParagraph" : "write")}
      description={
        <span className="line-clamp-2">
          <code>{object.slice(0, 8)}</code> {subject}
        </span>
      }
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" form="note" variant="primary" disabled={!namespace}>
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("explain")}</Explain>
        {!namespace && !namespaces ? (
          <SkeletonRows count={2} />
        ) : (
          <Text
            // Another list has another note.
            key={isOther ? other : namespace}
            repoId={repoId}
            namespace={isNameWrong ? null : (namespace as string)}
            object={object}
            adds={adds}
            text={text}
            onChange={setText}
            isChecked={isChecked}
            onSave={async (value, isNew) => {
              setChecked(true);
              if (isNameWrong || !value.trim()) return;
              const isDone = adds
                ? await extendNote(repoId, namespace as string, object, value)
                : await writeNote(repoId, namespace as string, object, value, isNew);
              if (isDone) close();
            }}
          />
        )}
        {!adds && namespaces && (
          <Disclosure title={t("list.other")} defaultOpen={namespaces.refs.length > 1}>
            <Field label={t("list.label")} help={t("list.help")}>
              <Select
                value={chosen ?? namespaces.defaultRef}
                onValueChange={(value) => {
                  setChosen(value);
                  setText(null);
                }}
                options={[
                  ...choices(namespaces).map((value) => ({ value, label: shortName(value) })),
                  { value: other, label: t("list.new") },
                ]}
              />
            </Field>
            {isOther && (
              <Field
                label={t("list.name")}
                error={isChecked && isNameWrong && t("list.wrong")}
                help={t("list.nameHelp")}
              >
                <Input value={name} placeholder="review" onChange={(event) => setName(event.target.value)} />
              </Field>
            )}
          </Disclosure>
        )}
      </div>
    </Dialog>
  );
}

function Text({
  repoId,
  namespace,
  object,
  adds,
  text,
  onChange,
  isChecked,
  onSave,
}: {
  repoId: RepoId;
  /** Null while its name is being typed. */
  namespace: string | null;
  object: string;
  adds: boolean;
  text: string | null;
  onChange: (text: string) => void;
  isChecked: boolean;
  onSave: (text: string, isNew: boolean) => Promise<void>;
}) {
  const { t } = useTranslation("notes");
  const { data } = useNote(repoId, namespace, object);
  const saved = adds ? "" : (data ?? "");
  const value = text ?? saved.replace(/\n$/, "");
  const isEmpty = value.trim() === "";
  // What was read before typing must not be erased by an empty field.
  const isLoading = namespace !== null && data === undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the text arrives
  useEffect(() => {
    if (!isLoading && text === null && saved) onChange(saved.replace(/\n$/, ""));
  }, [isLoading]);
  return (
    <form
      id="note"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!isLoading) void onSave(value, !data);
      }}
    >
      <Field label={t(adds ? "paragraph" : "text")} error={isChecked && isEmpty && t("empty")}>
        <Textarea
          rows={7}
          value={value}
          disabled={isLoading}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
      </Field>
    </form>
  );
}
