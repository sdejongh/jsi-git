import { Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AttributesFile } from "@/bindings/AttributesFile";
import {
  Button,
  confirmDestructive,
  Dialog,
  ErrorState,
  Explain,
  Field,
  Input,
  openDialog,
  Segmented,
  Select,
  SkeletonRows,
  TextFileEditor,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions";
import { useAttributes, writeAttributes } from "@/ipc/config";
import type { RepoId } from "@/ipc/types";
import { useDraft } from "@/stores/drafts";
import { appendLine, rules } from "./attributes";

type Where = AttributesFile["type"];

/** What git does with each kind of file: line endings, binaries, how to merge. */
export function AttributesTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("config");
  const [where, setWhere] = useState<Where>("worktree");
  const [directory, setDirectory] = useState("");
  const file: AttributesFile =
    where === "worktree" && directory ? { type: "worktree", directory } : { type: where };
  const { data, error, refetch } = useAttributes(repoId, file);
  const draftKey = `attributes:${repoId}:${where}:${directory}`;
  const draft = useDraft(draftKey, data ?? "");
  const save = async (text: string): Promise<boolean> => {
    const isUndoable = where === "worktree";
    if (!isUndoable && data) {
      const isSure = await confirmDestructive({
        title: t("attributes.confirm"),
        description: t("attributes.confirmHelp"),
        losses: data
          .split("\n")
          .filter((line) => line.trim() && !text.split("\n").includes(line))
          .map((line, i) => ({ key: `${i}`, label: <code>{line}</code> })),
        lossesTitle: t("attributes.lost"),
        confirmLabel: t("replace"),
      });
      if (!isSure) return false;
    }
    const isDone = await runOperation({
      repoId,
      title: t("saving"),
      run: async () => {
        await writeAttributes(repoId, file, text, !isUndoable);
        return true;
      },
      success: t("attributes.saved"),
      undoable: isUndoable,
      refresh: ["status"],
    });
    return isDone === true;
  };
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-line border-b px-pad py-2.5 compact:py-1.5">
        <Segmented<Where>
          label={t("attributes.where")}
          value={where}
          onValueChange={setWhere}
          options={(["worktree", "info", "global"] as const).map((value) => ({
            value,
            label: t(`attributes.${value}`),
          }))}
        />
        {where === "worktree" && (
          <Input
            className="w-80"
            mono
            aria-label={t("attributes.directory")}
            placeholder={t("attributes.directory")}
            defaultValue={directory}
            onBlur={(event) => setDirectory(event.target.value.trim().replace(/^\/+|\/+$/g, ""))}
          />
        )}
        <p className="min-w-0 flex-1 basis-56 text-pretty text-muted text-sm">
          {t(`attributes.${where}Help`)}
        </p>
      </div>
      <Explain className="mx-pad my-3">{t("attributes.help")}</Explain>
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : data === undefined ? (
        <SkeletonRows />
      ) : (
        <TextFileEditor
          key={draftKey}
          draftKey={draftKey}
          saved={data}
          label={t("attributes.editor")}
          onSave={save}
        >
          <Button
            size="sm"
            icon={Plus}
            onClick={async () => {
              const line = await openDialog<string>(<RuleDialog />);
              if (line) draft.change(appendLine(draft.text, line));
            }}
          >
            {t("attributes.addRule")}
          </Button>
        </TextFileEditor>
      )}
    </div>
  );
}

/** Writes a rule without knowing its syntax. */
function RuleDialog() {
  const { t } = useTranslation("config");
  const { open, close } = useDialogHandle<string>();
  const [pattern, setPattern] = useState("");
  const [rule, setRule] = useState<keyof typeof rules>("text");
  const [isChecked, setChecked] = useState(false);
  const files = pattern.trim();
  const isWrong = !files || files.startsWith("!");
  // A pattern with spaces is written between quotes.
  const line = `${/[\s"]/.test(files) ? JSON.stringify(files) : files} ${rules[rule]}`;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("attributes.addRule")}
      onSubmit={() => (isWrong ? setChecked(true) : close(line))}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("attributes.insert")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field
          label={t("attributes.pattern")}
          help={t("attributes.patternHelp")}
          error={isChecked && isWrong && t("attributes.wrongPattern")}
        >
          <Input
            mono
            value={pattern}
            placeholder="*.png"
            onChange={(event) => setPattern(event.target.value)}
          />
        </Field>
        <Field label={t("attributes.rule")}>
          <Select
            value={rule}
            onValueChange={(value) => setRule(value as keyof typeof rules)}
            options={Object.keys(rules).map((value) => ({ value, label: t(`attributes.rules.${value}`) }))}
          />
        </Field>
        {!isWrong && <code className="rounded-control bg-sunken px-3 py-2 text-sm">{line}</code>}
      </div>
    </Dialog>
  );
}
