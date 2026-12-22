import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CreateTagOptions } from "@/bindings/CreateTagOptions";
import {
  Button,
  CommandPreview,
  Dialog,
  Disclosure,
  Explain,
  Field,
  Input,
  RadioList,
  Textarea,
  useDialogHandle,
} from "@/components";
import { findRef, nameProblem, RefPicker, suggestName, toRevision, useRefs } from "@/components/refs";
import { useTag } from "@/ipc/tag";
import type { RepoId, Tag } from "@/ipc/types";
import { create, createCommand } from "./actions";
import { type Kind, kindOf } from "./model";

/** Creates a tag. With the name of one that exists, or for `move`, it takes the place of the old one. */
export function CreateTagDialog({
  repoId,
  target: initial,
  move,
}: {
  repoId: RepoId;
  target?: string;
  move?: Tag;
}) {
  const { t } = useTranslation("tags");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const tags = refs.flatMap((ref) => ref.tag ?? []);
  const [name, setName] = useState(move?.name ?? "");
  const [typed, setTarget] = useState(initial ?? "HEAD");
  const target = findRef(refs, typed)?.name ?? typed;
  const [chosen, setKind] = useState<Kind>();
  const [draft, setMessage] = useState<string>();
  const [key, setKey] = useState("");
  const existing = tags.find((tag) => tag.name === name);
  const replaced = existing ?? move;
  const kind = chosen ?? (replaced ? kindOf(replaced) : "annotated");
  const problem =
    name === ""
      ? null
      : nameProblem(
          name,
          tags.map((tag) => tag.name),
        );
  const isBad = problem !== null && problem !== "taken";
  // Moving a tag should not lose what it says.
  const old = useTag(repoId, replaced?.name ?? "", replaced !== undefined).data?.annotation?.message;
  const message = draft ?? old?.trimEnd() ?? "";
  const hasMessage = kind !== "lightweight";
  const ready = name !== "" && !isBad && target.trim() !== "" && (!hasMessage || message.trim() !== "");
  const options: CreateTagOptions = {
    target: toRevision(refs, target),
    kind:
      kind === "lightweight"
        ? { type: "lightweight" }
        : kind === "annotated"
          ? { type: "annotated", message }
          : { type: "signed", message, ...(key.trim() !== "" && { key: key.trim() }) },
    ...(existing && { force: true }),
  };
  const submit = () => {
    if (!ready) return;
    close();
    void create(repoId, name, target, options);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={move ? t("create.moveTitle", { name: move.name }) : t("create.title")}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {existing ? t("create.move") : t("create.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("create.explain")}</Explain>
        {!move && (
          <Field
            label={t("create.name")}
            error={isBad ? t(problem === "invalid" ? "create.invalid" : "create.folder") : undefined}
            help={existing ? t("create.exists", { name, oid: existing.target.slice(0, 8) }) : undefined}
          >
            <Input
              mono
              autoFocus
              value={name}
              placeholder="v1.0.0"
              onChange={({ target: input }) => setName(suggestName(input.value))}
            />
          </Field>
        )}
        <Field label={t("create.target")} help={move ? t("create.moveHelp") : undefined}>
          <RefPicker repoId={repoId} value={target} onChange={setTarget} />
        </Field>
        <Field label={t("create.kind")}>
          <RadioList<Kind>
            label={t("create.kind")}
            value={kind}
            onValueChange={setKind}
            options={(["annotated", "signed", "lightweight"] as const).map((value) => ({
              value,
              label: t(`kind.${value}`),
              help: t(`create.${value}Help`),
            }))}
          />
        </Field>
        {hasMessage && (
          <Field label={t("create.message")} required>
            <Textarea
              rows={4}
              value={message}
              placeholder={t("create.placeholder")}
              onChange={({ target: input }) => setMessage(input.value)}
            />
          </Field>
        )}
        {kind === "signed" && (
          <Disclosure defaultOpen={false}>
            <Field label={t("create.key")} help={t("create.keyHelp")} optional>
              <Input mono value={key} onChange={({ target: input }) => setKey(input.value)} />
            </Field>
          </Disclosure>
        )}
        <CommandPreview command={createCommand(name || "…", target, options)} />
      </div>
    </Dialog>
  );
}
