import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ToolCommand } from "@/bindings/ToolCommand";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { Input } from "@/components/Input";
import { Select } from "@/components/Select";
import { guard } from "@/extensions/actions";
import { useInstalledTools } from "@/ipc/app";
import { useSettings } from "@/stores/settings";
import { joinWords, splitWords } from "../activity/arguments";
import { SettingsSection } from "./SettingsSection";

const automatic = "automatic";
const other = "other";

const isSame = (a: ToolCommand, b: ToolCommand) =>
  a.program === b.program && joinWords(a.args) === joinWords(b.args);

/** The programs that JSI Git starts: text editor and terminal. */
export function ToolsPanel() {
  const { t } = useTranslation("settings");
  return (
    <>
      <SettingsSection title={t("tools.editor")} description={t("tools.editorHelp")}>
        <Editor />
      </SettingsSection>
      <SettingsSection title={t("tools.terminal")} description={t("tools.terminalHelp")}>
        <Terminal />
      </SettingsSection>
    </>
  );
}

function Editor() {
  const { t } = useTranslation("settings");
  const editor = useSettings((state) => state.tools.editor);
  const update = useSettings((state) => state.update);
  const { data } = useInstalledTools();
  const [isOther, setOther] = useState(false);
  if (!data) return null;
  const editors = data.editors;
  const known = editor && editors.find(({ command }) => isSame(command, editor));
  const value = isOther || (editor && !known) ? other : known ? known.name : automatic;
  const save = (next: ToolCommand | null) => guard(null, () => update({ tools: { editor: next } }));
  const first = editors[0]?.name;
  return (
    <div className="flex flex-col gap-4">
      <Select<string>
        className="w-80"
        label={t("tools.editor")}
        value={value}
        onValueChange={(next) => {
          setOther(next === other);
          if (next !== other) void save(editors.find(({ name }) => name === next)?.command ?? null);
        }}
        options={[
          {
            value: automatic,
            label: first ? t("tools.automatic", { name: first }) : t("tools.noneFound"),
          },
          ...editors.map(({ name }) => ({ value: name, label: name })),
          { value: other, label: t("tools.other") },
        ]}
      />
      {value === other && <Command command={editor} onSave={save} />}
    </div>
  );
}

function Terminal() {
  const { t } = useTranslation("settings");
  const terminal = useSettings((state) => state.tools.terminal);
  const update = useSettings((state) => state.update);
  const [isOther, setOther] = useState(terminal !== null);
  const save = (next: ToolCommand | null) => guard(null, () => update({ tools: { terminal: next } }));
  return (
    <div className="flex flex-col gap-4">
      <Select<string>
        className="w-80"
        label={t("tools.terminal")}
        value={isOther ? other : automatic}
        onValueChange={(next) => {
          setOther(next === other);
          if (next === automatic) void save(null);
        }}
        options={[
          { value: automatic, label: t("tools.systemTerminal") },
          { value: other, label: t("tools.other") },
        ]}
      />
      {isOther && <Command command={terminal} onSave={save} />}
    </div>
  );
}

function Command({
  command,
  onSave,
}: {
  command: ToolCommand | null;
  onSave: (command: ToolCommand) => Promise<void>;
}) {
  const { t } = useTranslation("settings");
  const [program, setProgram] = useState(command?.program ?? "");
  const [args, setArgs] = useState(joinWords(command?.args ?? []));
  const words = splitWords(args);
  const next = { program: program.trim(), args: words ?? [] };
  const isSaved = command !== null && isSame(command, next);
  return (
    <form
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(next);
      }}
    >
      <Field label={t("tools.program")} help={t("tools.programHelp")}>
        <Input mono value={program} onChange={(event) => setProgram(event.target.value)} />
      </Field>
      <Field
        optional
        label={t("tools.arguments")}
        error={words ? undefined : t("tools.openQuote")}
        help={t("tools.argumentsHelp", { path: "{path}" })}
      >
        <Input mono value={args} onChange={(event) => setArgs(event.target.value)} />
      </Field>
      <Button type="submit" className="self-start" disabled={!next.program || !words || isSaved}>
        {t("git.apply")}
      </Button>
    </form>
  );
}
