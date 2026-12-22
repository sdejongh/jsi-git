import { Copy, MessageSquareText } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PullRequestText } from "@/bindings/PullRequestText";
import {
  Banner,
  Button,
  CommandPreview,
  Field,
  formatCommand,
  Input,
  Select,
  Textarea,
  toast,
} from "@/components";
import { runOperation } from "@/extensions";
import { useBranches } from "@/ipc/branch";
import { describePullRequest } from "@/ipc/patch";
import { useRemotes } from "@/ipc/remote";
import type { Repository } from "@/ipc/types";
import { Form } from "./Form";

const custom = "custom";

/** The text of a mail that asks someone to pull a branch, as projects without a forge do. */
export function RequestTab({ repo }: { repo: Repository }) {
  const { t } = useTranslation("patches");
  const branches = (useBranches(repo.id).data ?? []).filter(({ current }) => !current);
  const remotes = useRemotes(repo.id).data ?? [];
  const [base, setBase] = useState<string | null>(null);
  const [remote, setRemote] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [result, setResult] = useState<PullRequestText | null>(null);
  const from =
    branches.find(({ fullName }) => fullName === base) ??
    branches.find(({ isDefault, remote: name }) => isDefault && name !== null) ??
    branches[0];
  const own = remote ?? remotes[0]?.name ?? custom;
  const url = own === custom ? typed.trim() : (remotes.find(({ name }) => name === own)?.urls[0] ?? "");
  const command = formatCommand("request-pull", from?.name ?? "…", url || "…", repo.branch ?? "HEAD");
  const run = async () => {
    if (!from || !url) return;
    const text = await runOperation({
      repoId: repo.id,
      title: t("request.running"),
      command,
      run: (opId) => describePullRequest(repo.id, from.fullName, url, repo.branch, opId),
      refresh: [],
    });
    if (text) setResult(text);
  };
  return (
    <Form
      help={t("request.help")}
      onSubmit={() => void run()}
      footer={
        <Button type="submit" variant="primary" icon={MessageSquareText} disabled={!from || !url}>
          {t("request.confirm")}
        </Button>
      }
    >
      <Field label={t("request.base")} help={t("request.baseHelp")} inline>
        <Select
          className="w-72"
          value={from?.fullName ?? ""}
          onValueChange={setBase}
          options={branches.map(({ fullName, name }) => ({ value: fullName, label: name }))}
        />
      </Field>
      <Field label={t("request.url")} help={t("request.urlHelp")} inline>
        <Select
          className="w-72"
          value={own}
          onValueChange={setRemote}
          options={[
            ...remotes.map(({ name, urls }) => ({ value: name, label: name, description: urls[0] })),
            { value: custom, label: t("request.other") },
          ]}
        />
      </Field>
      {own === custom && (
        <Field label={t("request.address")}>
          <Input mono value={typed} onChange={(event) => setTyped(event.target.value)} />
        </Field>
      )}
      <CommandPreview command={command} />
      {result && (
        <section className="flex flex-col gap-2">
          {result.warning && (
            <Banner tone="warning" className="rounded-control" title={t("request.warning")}>
              {result.warning}
            </Banner>
          )}
          <Field label={t("request.text")}>
            <Textarea
              mono
              rows={14}
              value={result.text}
              onChange={(event) => setResult({ ...result, text: event.target.value })}
            />
          </Field>
          <Button
            className="self-start"
            icon={Copy}
            onClick={async () => {
              await navigator.clipboard.writeText(result.text);
              toast({ tone: "success", title: t("components:copied"), duration: 2000 });
            }}
          >
            {t("request.copy")}
          </Button>
        </section>
      )}
    </Form>
  );
}
