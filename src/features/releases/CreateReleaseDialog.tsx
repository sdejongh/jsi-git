import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, Dialog, EmptyState, Field, Input, Select, useDialogHandle } from "@/components";
import {
  type Hosted,
  hostOf,
  MarkdownInput,
  runOnPlatform,
  useDraft,
  useHosting,
  WithHosting,
} from "@/components/forge";
import { navigate, runCommand } from "@/extensions";
import { accepted } from "@/extensions/push";
import { useTags } from "@/ipc/branch";
import { createRelease } from "@/ipc/forge";
import { pushRefs } from "@/ipc/remote";
import type { RepoId, Tag } from "@/ipc/types";

/** Announces a version. The tag is sent first: without it, the platform would make one from another commit. */
export function CreateReleaseDialog({ repoId, tag }: { repoId: RepoId; tag?: string }) {
  const { t } = useTranslation("releases");
  const { open, close } = useDialogHandle<string>();
  const hosting = useHosting(repoId);
  const { data: tags } = useTags(repoId);
  if (hosting.type === "ready" && tags && tags.length > 0)
    return <Form hosted={hosting.hosted} tags={tags} tag={tag} />;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()} title={t("create.title")}>
      <WithHosting repoId={repoId} what={t("what")}>
        {() =>
          tags && (
            <EmptyState
              title={t("create.noTag")}
              description={t("create.noTagHelp")}
              actions={
                <Button variant="primary" onClick={() => void runCommand("tag.create", repoId)}>
                  {t("create.makeTag")}
                </Button>
              }
            />
          )
        }
      </WithHosting>
    </Dialog>
  );
}

const byDate = (a: Tag, b: Tag) => (b.time ?? 0) - (a.time ?? 0);

function Form({ hosted, tags, tag }: { hosted: Hosted; tags: Tag[]; tag: string | undefined }) {
  const { t } = useTranslation("releases");
  const { open, close } = useDialogHandle<string>();
  const { repoId, remote, account, repo } = hosted;
  const { capabilities } = account;
  const sorted = [...tags].sort(byDate);
  const [chosen, setChosen] = useState(tag ?? sorted[0]?.name ?? "");
  const [typedName, setName] = useState<string>();
  const name = typedName ?? chosen;
  const [body, setBody] = useDraft(`${hosted.accountId}/${repo.owner}/${repo.name}/release/${chosen}`);
  const [draft, setDraft] = useState(false);
  const [typedPre, setPrerelease] = useState<boolean>();
  // "1.4.0-rc.1", as versions are usually written.
  const prerelease = capabilities.prereleases && (typedPre ?? /\d-?(alpha|beta|rc|pre|dev)/i.test(chosen));
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (chosen === "" || busy) return;
    setBusy(true);
    const release = await runOnPlatform({
      place: hosted,
      title: t("create.running", { name: chosen }),
      run: async (opId) => {
        const ref = `refs/tags/${chosen}`;
        accepted(await pushRefs(repoId, opId, remote, [{ source: ref, destination: ref }]));
        return createRelease(hosted, {
          tagName: chosen,
          target: null,
          name: name.trim() || chosen,
          body,
          draft: capabilities.draftReleases && draft,
          prerelease,
        });
      },
      success: t(draft ? "create.saved" : "create.done", { name: chosen }),
      reads: [["releases"]],
    });
    setBusy(false);
    if (!release) return;
    setBody("");
    close(release.tagName);
    navigate("releases", {}, repoId);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("create.title")}
      description={t("create.help", { host: hostOf(account.webUrl) })}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={chosen === ""} loading={busy}>
            {t(draft ? "create.save" : "create.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("create.tag")} help={t("create.tagHelp", { remote })}>
          <Select<string>
            value={chosen}
            onValueChange={setChosen}
            options={sorted.map((item) => ({
              value: item.name,
              label: item.name,
              description: item.subject,
            }))}
          />
        </Field>
        <Field label={t("create.name")}>
          <Input value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={t("create.notes")} optional>
          <MarkdownInput
            value={body}
            onChange={setBody}
            base={`${account.webUrl}/${repo.owner}/${repo.name}`}
            label={t("create.notes")}
            rows={7}
            onSubmit={() => void submit()}
          />
        </Field>
        {capabilities.prereleases && (
          <Checkbox
            checked={prerelease}
            onCheckedChange={setPrerelease}
            label={t("create.prerelease")}
            help={t("create.prereleaseHelp")}
          />
        )}
        {capabilities.draftReleases && (
          <Checkbox
            checked={draft}
            onCheckedChange={setDraft}
            label={t("create.draft")}
            help={t("create.draftHelp")}
          />
        )}
      </div>
    </Dialog>
  );
}
