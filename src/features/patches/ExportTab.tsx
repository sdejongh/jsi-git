import { FileDown, Send } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FormatPatchOptions } from "@/bindings/FormatPatchOptions";
import type { PatchSelection } from "@/bindings/PatchSelection";
import {
  Banner,
  Button,
  Checkbox,
  CommandPreview,
  Disclosure,
  Field,
  formatCommand,
  Input,
  RadioList,
  Select,
} from "@/components";
import { navigate, runOperation } from "@/extensions";
import { useBranches } from "@/ipc/branch";
import { useCommit } from "@/ipc/history";
import { formatPatches } from "@/ipc/patch";
import type { Repository } from "@/ipc/types";
import { explainVersion } from "@/sequencer/version";
import { DirectoryField } from "./DirectoryField";
import { Form } from "./Form";
import { rememberExport } from "./store";

export interface ExportSeries {
  revision: string;
  count: number;
}
type Which = "chosen" | "branch" | "last";

/** Commits as files, one for each, to give to someone or to send. */
export function ExportTab({ repo, series }: { repo: Repository; series: ExportSeries | null }) {
  const { t } = useTranslation("patches");
  const branches = useBranches(repo.id).data ?? [];
  const others = branches.filter(({ current }) => !current);
  const proposed =
    others.find(({ name }) => name === repo.upstream) ??
    others.find(({ isDefault }) => isDefault) ??
    others[0];
  const [which, setWhich] = useState<Which>(series ? "chosen" : "branch");
  const [base, setBase] = useState<string | null>(null);
  const [count, setCount] = useState("1");
  const [directory, setDirectory] = useState("");
  const [options, setOptions] = useState<FormatPatchOptions>({});
  const [written, setWritten] = useState<string[] | null>(null);
  const chosen = useCommit(repo.id, series?.revision ?? null).data?.commit;
  const from = others.find(({ fullName }) => fullName === base) ?? proposed;
  const number = Number(count);
  const set = (values: FormatPatchOptions) => setOptions({ ...options, ...values });

  const selection: PatchSelection | null =
    which === "chosen" && series
      ? { type: "last", ...series }
      : which === "last"
        ? Number.isInteger(number) && number > 0
          ? { type: "last", revision: "HEAD", count: number }
          : null
        : from
          ? { type: "range", range: { from: from.fullName, to: "HEAD", symmetric: false } }
          : null;
  const isAbsolute = /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(directory);
  const command = formatCommand(
    "format-patch",
    options.coverLetter && "--cover-letter",
    options.thread && "--thread",
    options.signoff && "--signoff",
    options.rerollCount !== undefined && `--reroll-count=${options.rerollCount}`,
    options.subjectPrefix && `--subject-prefix=${options.subjectPrefix}`,
    options.inReplyTo && `--in-reply-to=${options.inReplyTo}`,
    `--output-directory=${directory || "…"}`,
    selection?.type === "last" && `-${selection.count}`,
    selection?.type === "last"
      ? selection.revision.slice(0, 8)
      : selection?.type === "range" && `${from?.name}..HEAD`,
  );
  const run = async () => {
    if (!selection || !isAbsolute) return;
    const paths = await runOperation({
      repoId: repo.id,
      title: t("export.running"),
      command,
      run: (opId) => formatPatches(repo.id, selection, directory, options, opId),
      refresh: ["status"],
      onError: explainVersion,
    });
    if (!paths) return;
    setWritten(paths);
    rememberExport(repo.id, paths);
  };
  const flag = (name: "coverLetter" | "thread" | "signoff") => (
    <Checkbox
      checked={options[name] ?? false}
      onCheckedChange={(checked) => set({ [name]: checked })}
      label={t(`export.${name}`)}
      help={t(`export.${name}Help`)}
    />
  );
  return (
    <Form
      help={t("export.help")}
      onSubmit={() => void run()}
      footer={
        <Button type="submit" variant="primary" icon={FileDown} disabled={!selection || !isAbsolute}>
          {t("export.confirm")}
        </Button>
      }
    >
      {written && (
        <Banner
          tone={written.length > 0 ? "success" : "info"}
          className="rounded-control"
          title={t("export.done", { count: written.length })}
          onDismiss={() => setWritten(null)}
          actions={
            written.length > 0 && (
              <Button size="sm" icon={Send} onClick={() => navigate("patches", { tab: "send" }, repo.id)}>
                {t("export.sendNext")}
              </Button>
            )
          }
        >
          {written.length > 0 ? (
            <ul className="mt-1 max-h-36 select-text overflow-y-auto font-mono text-xs">
              {written.map((path) => (
                <li key={path}>{path.slice(directory.replace(/[\\/]+$/, "").length + 1)}</li>
              ))}
            </ul>
          ) : (
            t("export.nothing")
          )}
        </Banner>
      )}
      <fieldset>
        <legend className="mb-2 font-medium">{t("export.which")}</legend>
        <RadioList<Which>
          label={t("export.which")}
          value={which}
          onValueChange={setWhich}
          options={[
            ...(series
              ? [
                  {
                    value: "chosen" as const,
                    label: t("export.chosen", { count: series.count }),
                    help: chosen?.subject,
                  },
                ]
              : []),
            { value: "branch", label: t("export.branch"), help: t("export.branchHelp") },
            { value: "last", label: t("export.last") },
          ]}
        />
      </fieldset>
      {which === "branch" && (
        <Field label={t("export.base")} inline>
          <Select
            className="w-72"
            value={from?.fullName ?? ""}
            onValueChange={setBase}
            options={others.map(({ fullName, name }) => ({ value: fullName, label: name }))}
          />
        </Field>
      )}
      {which === "last" && (
        <Field label={t("export.count")} inline>
          <Input
            type="number"
            min={1}
            className="w-24"
            value={count}
            onChange={(event) => setCount(event.target.value)}
          />
        </Field>
      )}
      <DirectoryField
        label={t("export.directory")}
        help={t("export.directoryHelp")}
        value={directory}
        onChange={setDirectory}
      />
      <Disclosure>
        {flag("coverLetter")}
        {flag("signoff")}
        {flag("thread")}
        <Field label={t("export.prefix")} help={t("export.prefixHelp")} inline>
          <Input
            className="w-44"
            value={options.subjectPrefix ?? ""}
            placeholder="PATCH"
            onChange={(event) => set({ subjectPrefix: event.target.value || undefined })}
          />
        </Field>
        <Field label={t("export.version")} help={t("export.versionHelp")} inline>
          <Input
            type="number"
            min={1}
            className="w-24"
            value={options.rerollCount ?? ""}
            onChange={(event) => set({ rerollCount: Number(event.target.value) || undefined })}
          />
        </Field>
        <Field label={t("export.inReplyTo")} help={t("export.inReplyToHelp")} optional>
          <Input
            mono
            value={options.inReplyTo ?? ""}
            onChange={(event) => set({ inReplyTo: event.target.value.trim() || undefined })}
          />
        </Field>
      </Disclosure>
      <CommandPreview command={command} />
    </Form>
  );
}
