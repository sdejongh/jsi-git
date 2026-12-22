import { Pencil, Plus, Terminal, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import type { ConfigScope } from "@/bindings/ConfigScope";
import {
  Badge,
  Button,
  CommandText,
  Dialog,
  EmptyState,
  ErrorState,
  Explain,
  Field,
  IconButton,
  Input,
  openDialog,
  SkeletonRows,
  useDialogHandle,
} from "@/components";
import { useAliases, useConfigEntries } from "@/ipc/config";
import type { RepoId } from "@/ipc/types";
import { editValue, removeValue, saveSetting } from "./actions";
import { entriesFor } from "./everyday";
import { ProgramWarning, ScopeChoice, useRunsProgram } from "./SettingDialog";

/** Short names for commands typed in a terminal. */
export function AliasesTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("config");
  const { data, error, refetch } = useAliases(repoId);
  const entries = useConfigEntries(repoId).data;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data || !entries) return <SkeletonRows />;
  const add = (
    <Button
      size="sm"
      variant={data.length ? "secondary" : "primary"}
      icon={Plus}
      onClick={() => void openDialog(<AliasDialog repoId={repoId} />)}
    >
      {t("aliases.add")}
    </Button>
  );
  if (data.length === 0) {
    return (
      <EmptyState icon={Terminal} title={t("aliases.none")} description={t("aliases.help")} actions={add} />
    );
  }
  return (
    <div className="mx-auto w-full max-w-[820px] p-pad">
      <div className="mb-3 flex items-center justify-end gap-4">
        <Explain className="min-w-0 flex-1">{t("aliases.help")}</Explain>
        {add}
      </div>
      <ul className="flex flex-col gap-2">
        {data.map(({ name, command, runsShell, scope }) => {
          const own = entriesFor(entries, `alias.${name}`);
          const entry = own.at(-1);
          const others = own.filter((other) => other !== entry && other.origin === entry?.origin);
          return (
            <li
              key={name}
              className="flex items-center gap-3 rounded-control border border-line bg-surface px-3.5 py-2 compact:py-1"
            >
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <code className="font-semibold">git {name}</code>
                  <Badge>{t(`scope.name.${scope}`)}</Badge>
                  {runsShell && <Badge tone="modified">{t("aliases.shell")}</Badge>}
                </p>
                <code className="block select-text break-words text-muted text-sm">
                  {runsShell ? command.slice(1) : `git ${command}`}
                </code>
              </div>
              {entry && (
                <>
                  <IconButton
                    size="sm"
                    icon={Pencil}
                    label={t("aliases.edit", { name })}
                    onClick={() =>
                      void openDialog(
                        <AliasDialog repoId={repoId} name={name} entry={entry} others={others} />,
                      )
                    }
                  />
                  <IconButton
                    size="sm"
                    icon={Trash2}
                    label={t("aliases.remove", { name })}
                    onClick={() => void removeValue(repoId, entry, others)}
                  />
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function AliasDialog({
  repoId,
  name: savedName,
  entry,
  others = [],
}: {
  repoId: RepoId;
  name?: string;
  entry?: ConfigEntry;
  others?: readonly ConfigEntry[];
}) {
  const { t } = useTranslation("config");
  const { open, close } = useDialogHandle();
  const [typedName, setName] = useState(savedName ?? "");
  const [command, setCommand] = useState(entry && !entry.isMasked ? (entry.value ?? "") : "");
  const [scope, setScope] = useState<ConfigScope>("global");
  const [isChecked, setChecked] = useState(false);
  const name = typedName.trim();
  const isName = /^[a-z][a-z0-9-]*$/i.test(name);
  // People copy whole commands from the web.
  const value = command.trim().replace(/^git\s+/, "");
  const isProgram = useRunsProgram(isName ? `alias.${name}` : "", value);
  const save = async () => {
    setChecked(true);
    if (!isName || !value) return;
    const isDone = entry
      ? value === entry.value || (await editValue(repoId, entry, others, value))
      : await saveSetting(repoId, scope, `alias.${name}`, value);
    if (isDone) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={entry ? t("aliases.edit", { name }) : t("aliases.add")}
      onSubmit={() => void save()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        {!entry && (
          <Field
            label={t("aliases.name")}
            help={t("aliases.nameHelp")}
            error={isChecked && !isName && t("aliases.wrongName")}
          >
            <Input
              mono
              value={typedName}
              placeholder="lg"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        )}
        <Field
          label={t("aliases.command")}
          help={t("aliases.commandHelp")}
          error={isChecked && !value && t("required")}
        >
          <Input
            mono
            value={command}
            placeholder="log --graph --oneline"
            onChange={(event) => setCommand(event.target.value)}
          />
        </Field>
        {isName && value && (
          <div className="flex flex-wrap items-center gap-2 text-muted text-sm">
            <code>git {name}</code>
            <span aria-hidden>→</span>
            <CommandText command={value.startsWith("!") ? value.slice(1) : `git ${value}`} />
          </div>
        )}
        {!entry && <ScopeChoice value={scope} onChange={setScope} />}
        {isProgram && <ProgramWarning />}
      </div>
    </Dialog>
  );
}
