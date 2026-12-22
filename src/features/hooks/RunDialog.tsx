import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Banner,
  Button,
  CommandPreview,
  Dialog,
  Disclosure,
  Field,
  formatCommand,
  Input,
  isAbsolutePath,
  Output,
  Textarea,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions";
import { subscribe } from "@/ipc/events";
import { runHook } from "@/ipc/hooks";
import { cancelOperation } from "@/ipc/operation";
import type { RepoId } from "@/ipc/types";
import { canStop, usualArguments } from "./model";

/** Tries a hook now, without the commit or the push that would run it. */
export function RunDialog({ repoId, name }: { repoId: RepoId; name: string }) {
  const { t } = useTranslation("hooks");
  const { open, close } = useDialogHandle();
  const [args, setArgs] = useState((usualArguments[name] ?? []).join("\n"));
  const [stdinFile, setStdinFile] = useState("");
  const [output, setOutput] = useState("");
  const [running, setRunning] = useState<string | null>(null);
  const [exitCode, setExitCode] = useState<number | null | undefined>();
  const list = args.split("\n").filter((line) => line !== "");
  const file = stdinFile.trim();
  const isWrongFile = file !== "" && !isAbsolutePath(file);

  // Closing the dialog leaves nothing running that no one sees.
  useEffect(() => {
    if (running) return () => void cancelOperation(running).catch(() => {});
  }, [running]);

  const start = async () => {
    if (isWrongFile || running) return;
    setOutput("");
    setExitCode(undefined);
    let stop: (() => void) | undefined;
    const result = await runOperation({
      repoId,
      title: t("run.title", { name }),
      run: (opId) => {
        setRunning(opId);
        stop = subscribe("console:output", (line) => {
          if (line.opId === opId) setOutput((text) => text + line.text);
        });
        return runHook(repoId, name, { args: list, ...(file ? { stdinFile: file } : {}) }, opId);
      },
      refresh: ["status", "refs", "config"],
    });
    stop?.();
    setRunning(null);
    if (!result) return;
    setOutput(result.output);
    setExitCode(result.exitCode);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      size="lg"
      title={t("run.title", { name })}
      description={t("run.help")}
      onSubmit={() => void start()}
      footer={
        <>
          <Button onClick={() => close()}>{t("close")}</Button>
          {running ? (
            <Button variant="danger" onClick={() => void cancelOperation(running)}>
              {t("run.stop")}
            </Button>
          ) : (
            <Button type="submit" variant="primary">
              {t(exitCode === undefined ? "run.submit" : "run.again")}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Disclosure title={t("run.input")} defaultOpen={name in usualArguments}>
          <Field label={t("run.args")} help={t("run.argsHelp")} optional>
            <Textarea mono rows={2} value={args} onChange={(event) => setArgs(event.target.value)} />
          </Field>
          <Field
            label={t("run.stdin")}
            help={t("run.stdinHelp")}
            error={isWrongFile && t("run.wrongFile")}
            optional
          >
            <Input mono value={stdinFile} onChange={(event) => setStdinFile(event.target.value)} />
          </Field>
        </Disclosure>
        <CommandPreview
          command={formatCommand("hook", "run", name, ...(list.length ? ["--", ...list] : []))}
        />
        {(running || exitCode !== undefined) && (
          <Output text={output} label={t("run.output")} empty={t(running ? "run.waiting" : "run.silent")} />
        )}
        {exitCode !== undefined && !running && (
          <Banner
            className="rounded-control"
            tone={exitCode === 0 ? "success" : "warning"}
            title={t(exitCode === 0 ? "run.ok" : canStop(name) ? "run.refused" : "run.failed")}
          >
            {t("run.code", { code: exitCode ?? "?" })}
          </Banner>
        )}
      </div>
    </Dialog>
  );
}
