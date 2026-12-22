import { Play } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Field,
  formatCommand,
  Input,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions";
import { runInSubmodules } from "@/ipc/submodule";
import type { RepoId } from "@/ipc/types";

/** Runs a command that the user types in the folder of each submodule. */
export function ForeachDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("submodules");
  const { open, close } = useDialogHandle();
  const [typed, setCommand] = useState("git status --short --branch");
  const [recursive, setRecursive] = useState(true);
  const [output, setOutput] = useState<string | null>(null);
  const [isRunning, setRunning] = useState(false);
  const command = typed.trim();
  // `git submodule foreach` would take it for one of its options.
  const ready = command !== "" && !command.startsWith("-") && !isRunning;
  const shown = formatCommand("submodule", "foreach", recursive && "--recursive", command || "…");
  const run = async () => {
    if (!ready) return;
    setRunning(true);
    setOutput(null);
    const result = await runOperation({
      repoId,
      title: t("foreach.running"),
      command: shown,
      run: (opId) => runInSubmodules(repoId, opId, command, recursive),
      refresh: ["status", "refs", "config", "stash"],
    });
    setRunning(false);
    setOutput(result ?? null);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      size="lg"
      title={t("foreach.title")}
      description={t("foreach.help")}
      onSubmit={() => void run()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:close")}</Button>
          <Button type="submit" variant="primary" icon={Play} disabled={!ready}>
            {t("foreach.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("foreach.command")} help={t("foreach.commandHelp")} required>
          <Input mono value={typed} onChange={({ target }) => setCommand(target.value)} />
        </Field>
        <Checkbox checked={recursive} onCheckedChange={setRecursive} label={t("update.recursive")} />
        <CommandPreview command={shown} />
        {output !== null && (
          <section aria-label={t("foreach.output")}>
            <pre
              // biome-ignore lint/a11y/noNoninteractiveTabindex: scrolls with the keyboard
              tabIndex={0}
              className="max-h-72 select-text overflow-auto whitespace-pre-wrap rounded-control border border-line bg-sunken p-3 font-mono text-sm"
            >
              {output || t("foreach.nothing")}
            </pre>
          </section>
        )}
      </div>
    </Dialog>
  );
}
