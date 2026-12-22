import { Save } from "lucide-react";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { fromEditor, useDraft } from "@/stores/drafts";
import { Button } from "./Button";
import { cn } from "./cn";
import { Banner, SkeletonRows } from "./Feedback";

const CodeEditor = lazy(() => import("./CodeEditor"));

export interface TextFileEditorProps {
  /** Finds the draft again when the user comes back. */
  draftKey: string;
  saved: string;
  label: string;
  language?: string;
  /** Resolves with false when nothing was saved: the draft stays. */
  onSave: (text: string) => Promise<boolean>;
  saveLabel?: string;
  /** Allows to save a text that was not changed, for a new file made from a model. */
  isNew?: boolean;
  /** Next to the buttons. */
  children?: ReactNode;
  className?: string;
}

/** Edits a small text file: a hook, a list of attributes. What is written is kept until it is saved or undone. */
export function TextFileEditor({
  draftKey,
  saved,
  label,
  language,
  onSave,
  saveLabel,
  isNew = false,
  children,
  className,
}: TextFileEditorProps) {
  const { t } = useTranslation("components");
  const draft = useDraft(draftKey, saved);
  const [isSaving, setSaving] = useState(false);
  // Bytes that are not text were replaced when reading: saving would destroy them.
  const isBinary = saved.includes("\ufffd");
  const canSave = (draft.isChanged || isNew) && !isBinary && !isSaving;
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      if (await onSave(fromEditor(draft.text, saved))) draft.discard();
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      {isBinary && <Banner tone="warning" title={t("editor.notText")} />}
      <div className="min-h-32 flex-1 overflow-hidden bg-surface">
        <Suspense fallback={<SkeletonRows count={4} />}>
          <CodeEditor
            value={draft.text}
            onChange={draft.change}
            label={label}
            language={language}
            readOnly={isBinary}
            onSave={() => void save()}
          />
        </Suspense>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-line border-t px-pad py-2 compact:py-1">
        <Button size="sm" variant="primary" icon={Save} loading={isSaving} disabled={!canSave} onClick={save}>
          {saveLabel ?? t("editor.save")}
        </Button>
        {draft.isChanged && (
          <>
            <Button size="sm" onClick={draft.discard}>
              {t("editor.discard")}
            </Button>
            <span className="text-modified text-sm" role="status">
              {t("editor.unsaved")}
            </span>
          </>
        )}
        <div className="ml-auto flex items-center gap-2">{children}</div>
      </div>
    </div>
  );
}
