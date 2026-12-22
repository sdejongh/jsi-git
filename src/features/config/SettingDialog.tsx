import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import type { ConfigScope } from "@/bindings/ConfigScope";
import { Banner, Button, Checkbox, Dialog, Field, Input, Segmented, useDialogHandle } from "@/components";
import { reportError } from "@/extensions";
import { runsProgram } from "@/ipc/config";
import type { RepoId } from "@/ipc/types";
import { appendValue, editValue, saveSetting } from "./actions";
import { entriesFor, keyProblem } from "./everyday";

/** Whether git would run this value, asked while it is typed. */
export function useRunsProgram(key: string, value: string): boolean {
  const [isProgram, setProgram] = useState(false);
  useEffect(() => {
    if (keyProblem(key)) return setProgram(false);
    let isCurrent = true;
    runsProgram(key, value).then((answer) => isCurrent && setProgram(answer), reportError);
    return () => {
      isCurrent = false;
    };
  }, [key, value]);
  return isProgram;
}

export function ProgramWarning() {
  const { t } = useTranslation("config");
  return (
    <Banner tone="warning" title={t("program.title")} className="rounded-control">
      {t("program.help")}
    </Banner>
  );
}

/** A new setting, by its name in git. */
export function AddSettingDialog({
  repoId,
  entries,
  initialKey = "",
}: {
  repoId: RepoId;
  entries: readonly ConfigEntry[];
  initialKey?: string;
}) {
  const { t } = useTranslation("config");
  const { open, close } = useDialogHandle();
  const [key, setKey] = useState(initialKey);
  const [value, setValue] = useState("");
  const [scope, setScope] = useState<ConfigScope>("local");
  const [keepsOthers, setKeepsOthers] = useState(true);
  const [isChecked, setChecked] = useState(false);
  const name = key.trim();
  const problem = keyProblem(name);
  const existing = problem ? [] : entriesFor(entries, name).filter((entry) => entry.scope === scope);
  const isProgram = useRunsProgram(name, value);
  const save = async () => {
    setChecked(true);
    if (problem) return;
    const adds = existing.length > 0 && keepsOthers;
    const isDone = adds
      ? await appendValue(repoId, { type: scope }, name, value)
      : await saveSetting(repoId, scope, name, value);
    if (isDone) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("add.title")}
      onSubmit={() => void save()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("add.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field
          label={t("add.key")}
          help={t("add.keyHelp")}
          error={isChecked && problem && t(`add.wrong.${problem}`)}
        >
          <Input
            mono
            value={key}
            placeholder="section.name"
            onChange={(event) => setKey(event.target.value)}
          />
        </Field>
        <Field label={t("add.value")}>
          <Input mono value={value} onChange={(event) => setValue(event.target.value)} />
        </Field>
        <ScopeChoice value={scope} onChange={setScope} />
        {existing.length > 0 && (
          <Checkbox
            checked={keepsOthers}
            onCheckedChange={setKeepsOthers}
            label={t("add.keepOthers", { count: existing.length })}
            help={t("add.keepOthersHelp")}
          />
        )}
        {isProgram && <ProgramWarning />}
      </div>
    </Dialog>
  );
}

export function ScopeChoice({
  value,
  onChange,
}: {
  value: ConfigScope;
  onChange: (scope: ConfigScope) => void;
}) {
  const { t } = useTranslation("config");
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-medium" aria-hidden>
        {t("scope.label")}
      </span>
      <Segmented<ConfigScope>
        label={t("scope.label")}
        value={value}
        onValueChange={onChange}
        options={[
          { value: "local", label: t("scope.local") },
          { value: "global", label: t("scope.global") },
        ]}
      />
    </div>
  );
}

/** Another value for one line of a file. */
export function EditValueDialog({
  repoId,
  entry,
  others,
}: {
  repoId: RepoId;
  entry: ConfigEntry;
  others: readonly ConfigEntry[];
}) {
  const { t } = useTranslation("config");
  const { open, close } = useDialogHandle();
  // What is masked is not known here: it can only be replaced.
  const before = entry.isMasked ? "" : (entry.value ?? "true");
  const [value, setValue] = useState(before);
  const isProgram = useRunsProgram(entry.key, value);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("edit.title", { name: entry.key })}
      description={entry.origin}
      onSubmit={async () => {
        if (value === before || (await editValue(repoId, entry, others, value))) close();
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t("add.value")} help={entry.isMasked && t("edit.masked")}>
          <Input mono value={value} onChange={(event) => setValue(event.target.value)} />
        </Field>
        {isProgram && <ProgramWarning />}
      </div>
    </Dialog>
  );
}
