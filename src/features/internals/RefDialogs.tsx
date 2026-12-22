import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { InspectedRef } from "@/bindings/InspectedRef";
import { Button, Dialog, Field, Input, useDialogHandle } from "@/components";
import { RefPicker, toRevision, useRefs } from "@/components/refs";
import type { RepoId } from "@/ipc/types";
import { moveRef, pointAt } from "./actions";
import { isRefName } from "./model";

/** Points a ref at an object. Without `reference`, makes a new one. */
export function MoveRefDialog({ repoId, reference }: { repoId: RepoId; reference?: InspectedRef }) {
  const { t } = useTranslation("internals");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const [typedName, setName] = useState(reference?.name ?? "refs/");
  const [target, setTarget] = useState("");
  const [message, setMessage] = useState("");
  const [isChecked, setChecked] = useState(false);
  const name = typedName.trim();
  const isWrongName = !reference && !isRefName(name);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={reference ? t("refs.moveTitle", { name }) : t("refs.newDirect")}
      description={t("refs.moveHelp")}
      onSubmit={async () => {
        setChecked(true);
        if (isWrongName || !target.trim()) return;
        const revision = toRevision(refs, target);
        if (await moveRef(repoId, reference ?? null, name, revision, message.trim() || null)) close();
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t(reference ? "refs.move" : "refs.create")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        {!reference && (
          <Field
            label={t("refs.name")}
            help={t("refs.nameHelp")}
            error={isChecked && isWrongName && t("refs.wrongName")}
          >
            <Input mono value={typedName} onChange={(event) => setName(event.target.value)} />
          </Field>
        )}
        <Field
          label={t("refs.target")}
          help={t("refs.targetHelp")}
          error={isChecked && !target.trim() && t("required")}
        >
          <RefPicker repoId={repoId} value={target} onChange={setTarget} />
        </Field>
        <Field label={t("refs.message")} help={t("refs.messageHelp")} optional>
          <Input value={message} onChange={(event) => setMessage(event.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

/** Makes a ref follow another one. */
export function PointRefDialog({ repoId, reference }: { repoId: RepoId; reference?: InspectedRef }) {
  const { t } = useTranslation("internals");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const [typedName, setName] = useState(reference?.name ?? "refs/");
  const [typedTarget, setTarget] = useState(reference?.symbolicTarget ?? "");
  const [isChecked, setChecked] = useState(false);
  const name = typedName.trim();
  const target = toRevision(refs, typedTarget);
  const isHead = name === "HEAD";
  const isWrongName = !reference && !isRefName(name);
  // Git refuses to work when HEAD follows anything but a branch.
  const isWrongTarget = isHead ? !/^refs\/heads\/./.test(target) || !isRefName(target) : !isRefName(target);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={reference ? t("refs.pointTitle", { name }) : t("refs.newSymbolic")}
      description={t(isHead ? "refs.headHelp" : "refs.pointHelp")}
      onSubmit={async () => {
        setChecked(true);
        if (isWrongName || isWrongTarget) return;
        if (await pointAt(repoId, reference ?? null, name, target)) close();
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t(reference ? "refs.point" : "refs.create")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        {!reference && (
          <Field
            label={t("refs.name")}
            help={t("refs.nameHelp")}
            error={isChecked && isWrongName && t("refs.wrongName")}
          >
            <Input mono value={typedName} onChange={(event) => setName(event.target.value)} />
          </Field>
        )}
        <Field
          label={t("refs.followed")}
          error={isChecked && isWrongTarget && t(isHead ? "refs.wrongHead" : "refs.wrongName")}
        >
          <RefPicker
            repoId={repoId}
            value={typedTarget}
            onChange={setTarget}
            filter={isHead ? ({ kind }) => kind === "local" : undefined}
          />
        </Field>
      </div>
    </Dialog>
  );
}
