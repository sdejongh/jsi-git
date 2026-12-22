import { CircleCheck, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AddRemoteOptions } from "@/bindings/AddRemoteOptions";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Disclosure,
  Field,
  formatCommand,
  Input,
  Select,
  Textarea,
  useDialogHandle,
} from "@/components";
import { normalizeError } from "@/ipc/errors";
import { getPushRefspecs, getRemoteRefs, useRemotes } from "@/ipc/remote";
import type { Remote, RepoId } from "@/ipc/types";
import { add, edit } from "./actions";
import { defaultRefspec, hasPassword, isRemoteName, maskUrl, toLines } from "./model";

type Tags = "usual" | "all" | "none";
type Test = { type: "running" } | { type: "works"; count: number } | { type: "failed"; message: string };

/** Adds a remote, or edits the addresses and refspecs of one. */
export function RemoteDialog({ repoId, remote }: { repoId: RepoId; remote?: Remote }) {
  const { t } = useTranslation("remotes");
  const { open, close } = useDialogHandle<string>();
  const { data: remotes } = useRemotes(repoId);
  const [typedName, setName] = useState<string>();
  const name = remote?.name ?? typedName ?? (remotes?.length === 0 ? "origin" : "upstream");
  const [address, setAddress] = useState(remote?.urls[0] ?? "");
  const [moreUrls, setMoreUrls] = useState(remote?.urls.slice(1).join("\n") ?? "");
  const [pushUrls, setPushUrls] = useState(remote?.pushUrls.join("\n") ?? "");
  const [fetchRefspecs, setFetchRefspecs] = useState(remote?.fetchRefspecs.join("\n") ?? "");
  const [pushRefspecs, setPushRefspecs] = useState("");
  const [oldPushRefspecs, setOldPushRefspecs] = useState<string[]>();
  const [fetches, setFetches] = useState(true);
  const [tags, setTags] = useState<Tags>("usual");
  const [branches, setBranches] = useState("");
  const [mirror, setMirror] = useState<"none" | "fetch" | "push">("none");
  const [test, setTest] = useState<Test>();

  const remoteName = remote?.name;
  useEffect(() => {
    if (remoteName === undefined) return;
    void getPushRefspecs(repoId, remoteName).then(
      (specs) => {
        setOldPushRefspecs(specs);
        setPushRefspecs(specs.join("\n"));
      },
      // Without them the dialog still works, but must not erase what it could not read.
      () => setOldPushRefspecs(undefined),
    );
  }, [repoId, remoteName]);

  const url = address.trim();
  const isTaken = !remote && (remotes?.some((other) => other.name === name) ?? false);
  const isValid = isRemoteName(name);
  // An address that already has one can be kept, but none is added: passwords belong to the keyring.
  const known = [...(remote?.urls ?? []), ...(remote?.pushUrls ?? [])];
  const secret = [url, ...toLines(moreUrls), ...toLines(pushUrls)].find(
    (address) => hasPassword(address) && !known.includes(address),
  );
  const ready =
    url !== "" && !secret && isValid && !isTaken && (!remote || toLines(fetchRefspecs).length > 0);
  const only = toLines(branches);
  const options: AddRemoteOptions = {
    ...(fetches && { fetch: true }),
    ...(tags !== "usual" && { tags: tags === "all" }),
    ...(only.length > 0 && mirror === "none" && { branches: only }),
    ...(mirror !== "none" && { mirror }),
  };
  const submit = async () => {
    if (!ready) return;
    if (remote) {
      close();
      const kept = oldPushRefspecs ?? [];
      await edit(
        repoId,
        remote.name,
        {
          urls: remote.urls,
          pushUrls: remote.pushUrls,
          fetchRefspecs: remote.fetchRefspecs,
          pushRefspecs: kept,
        },
        {
          urls: [url, ...toLines(moreUrls)],
          pushUrls: toLines(pushUrls),
          fetchRefspecs: toLines(fetchRefspecs),
          pushRefspecs: oldPushRefspecs ? toLines(pushRefspecs) : kept,
        },
      );
      return;
    }
    if (await add(repoId, name, url, options)) close(name);
  };
  const runTest = async () => {
    setTest({ type: "running" });
    try {
      const { refs } = await getRemoteRefs(repoId, crypto.randomUUID(), { type: "url", url });
      setTest({ type: "works", count: refs.filter((ref) => ref.name.startsWith("refs/heads/")).length });
    } catch (cause) {
      setTest({ type: "failed", message: normalizeError(cause).detail });
    }
  };
  const command = remote
    ? formatCommand("remote", "set-url", name, maskUrl(url) || "…")
    : formatCommand(
        "remote",
        "add",
        fetches && "-f",
        tags !== "usual" && (tags === "all" ? "--tags" : "--no-tags"),
        mirror !== "none" && `--mirror=${mirror}`,
        ...(options.branches ?? []).flatMap((branch) => ["-t", branch]),
        name || "…",
        maskUrl(url) || "https://…",
      );
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={remote ? t("edit.title", { name }) : t("add.title")}
      description={remote ? undefined : t("add.help")}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button
            variant="ghost"
            className="mr-auto"
            disabled={url === ""}
            loading={test?.type === "running"}
            onClick={() => void runTest()}
          >
            {t("test.action")}
          </Button>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {remote ? t("edit.submit") : t("add.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("add.url")} help={t("add.urlHelp")} error={secret ? t("add.password") : undefined}>
          <Input
            mono
            autoFocus
            placeholder="https://example.org/team/project.git"
            value={address}
            onChange={({ target }) => {
              setAddress(target.value);
              setTest(undefined);
            }}
          />
        </Field>
        <div aria-live="polite">
          {test?.type === "works" && (
            <p className="flex items-center gap-2 text-sm">
              <CircleCheck className="size-icon shrink-0 text-added" aria-hidden />
              {t("test.works", { count: test.count })}
            </p>
          )}
          {test?.type === "failed" && (
            <p className="flex items-start gap-2 text-sm">
              <TriangleAlert className="mt-0.5 size-icon shrink-0 text-conflict" aria-hidden />
              <span className="min-w-0 break-words">
                {t("test.failed")} {maskUrl(test.message)}
              </span>
            </p>
          )}
        </div>
        {!remote && (
          <>
            <Field
              label={t("add.name")}
              help={t("add.nameHelp")}
              error={isTaken ? t("add.taken") : name !== "" && !isValid ? t("add.invalid") : undefined}
            >
              <Input
                mono
                className="max-w-60"
                value={name}
                onChange={({ target }) => setName(target.value)}
              />
            </Field>
            <Checkbox
              checked={fetches}
              onCheckedChange={setFetches}
              label={t("add.fetch")}
              help={t("add.fetchHelp")}
            />
          </>
        )}
        <Disclosure defaultOpen={false}>
          {remote ? (
            <>
              <Field label={t("edit.pushUrls")} help={t("edit.pushUrlsHelp")} optional>
                <Textarea
                  mono
                  rows={2}
                  value={pushUrls}
                  onChange={({ target }) => setPushUrls(target.value)}
                />
              </Field>
              <Field label={t("edit.moreUrls")} help={t("edit.moreUrlsHelp")} optional>
                <Textarea
                  mono
                  rows={2}
                  value={moreUrls}
                  onChange={({ target }) => setMoreUrls(target.value)}
                />
              </Field>
              <Field
                label={t("edit.fetchRefspecs")}
                help={t("edit.fetchRefspecsHelp", { usual: defaultRefspec(name) })}
                error={toLines(fetchRefspecs).length === 0 ? t("edit.fetchRefspecsNeeded") : undefined}
              >
                <Textarea
                  mono
                  rows={2}
                  value={fetchRefspecs}
                  onChange={({ target }) => setFetchRefspecs(target.value)}
                />
              </Field>
              <Field label={t("edit.pushRefspecs")} help={t("edit.pushRefspecsHelp")} optional>
                <Textarea
                  mono
                  rows={2}
                  disabled={!oldPushRefspecs}
                  value={pushRefspecs}
                  onChange={({ target }) => setPushRefspecs(target.value)}
                />
              </Field>
            </>
          ) : (
            <>
              <Field label={t("fetch.tags")}>
                <Select<Tags>
                  value={tags}
                  onValueChange={setTags}
                  options={(["usual", "all", "none"] as const).map((value) => ({
                    value,
                    label: t(`fetch.tag.${value}`),
                  }))}
                />
              </Field>
              <Field label={t("add.branches")} help={t("add.branchesHelp")} optional>
                <Textarea
                  mono
                  rows={2}
                  disabled={mirror !== "none"}
                  value={branches}
                  onChange={({ target }) => setBranches(target.value)}
                />
              </Field>
              <Field label={t("add.mirror")} help={t(`add.mirrorHelp.${mirror}`)}>
                <Select
                  value={mirror}
                  onValueChange={setMirror}
                  options={(["none", "fetch", "push"] as const).map((value) => ({
                    value,
                    label: t(`add.mirrors.${value}`),
                  }))}
                />
              </Field>
            </>
          )}
        </Disclosure>
        <CommandPreview command={command} />
      </div>
    </Dialog>
  );
}
