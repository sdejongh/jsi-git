import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StashPushOptions } from "@/bindings/StashPushOptions";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Disclosure,
  EmptyState,
  Explain,
  Field,
  FilePath,
  Input,
  RadioList,
  useDialogHandle,
  VirtualList,
} from "@/components";
import { useStatus } from "@/ipc/status";
import type { FileStatus, RepoId } from "@/ipc/types";
import { create, createCommand } from "./actions";

type What = "all" | "staged" | "chosen";
const keyOf = (file: FileStatus) => file.path;

/** Puts changes aside: all of them, only the staged ones, or chosen files. */
export function CreateStashDialog({ repoId, paths }: { repoId: RepoId; paths?: readonly string[] }) {
  const { t } = useTranslation("stash");
  const { open, close } = useDialogHandle();
  const { data } = useStatus(repoId);
  const files = useMemo(() => (data?.files ?? []).filter((file) => file.kind !== "ignored"), [data]);
  const [message, setMessage] = useState("");
  const [what, setWhat] = useState<What>(paths ? "chosen" : "all");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(paths));
  const [includeUntracked, setUntracked] = useState(true);
  const [includeIgnored, setIgnored] = useState(false);
  const [keepIndex, setKeepIndex] = useState(false);
  const hasStaged = files.some((file) => file.staged !== null);
  const picked = files.filter((file) => chosen.has(file.path));
  const toggle = (items: readonly FileStatus[]) => {
    const next = new Set(chosen);
    const add = items.some((file) => !next.has(file.path));
    for (const { path } of items) add ? next.add(path) : next.delete(path);
    setChosen(next);
  };

  const options: StashPushOptions = {
    ...(message.trim() !== "" && { message: message.trim() }),
    ...(what === "staged" && { stagedOnly: true }),
    ...(what === "all" && includeUntracked && { includeUntracked }),
    ...(what === "all" && includeIgnored && { includeIgnored }),
    ...(what === "chosen" && {
      paths: picked.map((file) => file.path),
      // Git refuses the path of an untracked file otherwise.
      ...(picked.some((file) => file.kind === "untracked") && { includeUntracked: true }),
    }),
    ...(what !== "staged" && keepIndex && { keepIndex }),
  };
  const canStash = files.length > 0 || (what === "all" && includeIgnored);
  const ready = canStash && (what !== "staged" || hasStaged) && (what !== "chosen" || picked.length > 0);
  const submit = () => {
    if (!ready) return;
    close();
    void create(repoId, options);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("create.title")}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("create.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("create.explain")}</Explain>
        <Field label={t("create.message")} help={t("create.messageHelp")} optional>
          <Input
            autoFocus
            value={message}
            placeholder={t("create.placeholder")}
            onChange={({ target }) => setMessage(target.value)}
          />
        </Field>
        <Field label={t("create.what")}>
          <RadioList<What>
            label={t("create.what")}
            value={what}
            onValueChange={setWhat}
            options={[
              { value: "all", label: t("create.all"), help: t("create.allHelp") },
              {
                value: "staged",
                label: t("create.staged"),
                help: hasStaged ? t("create.stagedHelp") : t("create.nothingStaged"),
                disabled: !hasStaged,
              },
              { value: "chosen", label: t("create.chosen"), help: t("create.chosenHelp") },
            ]}
          />
        </Field>
        {what === "chosen" && (
          <div className="flex h-52 flex-col overflow-hidden rounded-control border border-line">
            <VirtualList
              items={files}
              getKey={keyOf}
              getText={keyOf}
              getLabel={({ path }) => (chosen.has(path) ? t("create.isChosen", { path }) : path)}
              label={t("create.chosen")}
              selectionMode="multiple"
              onSpace={toggle}
              onActivate={(file) => toggle([file])}
              rowHeight={32}
              empty={<EmptyState title={t("create.clean")} />}
              renderRow={(file) => (
                <>
                  <span className="flex" onPointerDown={(event) => event.stopPropagation()}>
                    <Checkbox
                      checked={chosen.has(file.path)}
                      onCheckedChange={() => toggle([file])}
                      ariaLabel={file.path}
                    />
                  </span>
                  <FilePath path={file.path} className="ml-2.5 min-w-0 flex-1" />
                  {file.kind === "untracked" && (
                    <span className="ml-2 text-sm text-subtle">{t("part.untracked")}</span>
                  )}
                </>
              )}
            />
          </div>
        )}
        {what === "all" && (
          <Checkbox
            checked={includeUntracked}
            onCheckedChange={setUntracked}
            label={t("create.untracked")}
            help={t("create.untrackedHelp")}
          />
        )}
        {what !== "staged" && (
          <Disclosure defaultOpen={false}>
            <Checkbox
              checked={keepIndex}
              onCheckedChange={setKeepIndex}
              label={t("create.keepIndex")}
              help={t("create.keepIndexHelp")}
            />
            {what === "all" && (
              <Checkbox
                checked={includeIgnored}
                onCheckedChange={setIgnored}
                label={t("create.ignored")}
                help={t("create.ignoredHelp")}
              />
            )}
          </Disclosure>
        )}
        {data && files.length === 0 && <p className="text-muted">{t("create.clean")}</p>}
        <CommandPreview command={createCommand(options)} />
      </div>
    </Dialog>
  );
}
