import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IdentityProfile } from "@/bindings/IdentityProfile";
import { Button, Checkbox, Dialog, Disclosure, Field, Input, Select, useDialogHandle } from "@/components";
import { type Profile, profiles } from "./profiles";

const formats = ["openpgp", "ssh", "x509"] as const;

export function ProfileDialog({
  profile,
  values = {},
}: {
  profile: Profile | null;
  values?: IdentityProfile;
}) {
  const { t } = useTranslation("config");
  const { open, close } = useDialogHandle();
  const [draft, setDraft] = useState<IdentityProfile & { label: string }>(
    profile ?? { label: "", ...values },
  );
  const [isChecked, setChecked] = useState(false);
  const set = (next: Partial<typeof draft>) => setDraft({ ...draft, ...next });
  const name = draft.name?.trim() ?? "";
  const email = draft.email?.trim() ?? "";
  const label = draft.label.trim();
  const isEmail = /^[^\s<>@]+@[^\s<>@]+$/.test(email);
  const save = () => {
    setChecked(true);
    if (!label || !name || !isEmail) return;
    const signingKey = draft.signingKey?.trim() || undefined;
    profiles.save({
      id: profile?.id ?? crypto.randomUUID(),
      label,
      name,
      email,
      ...(signingKey ? { signingKey } : {}),
      ...(draft.signingFormat ? { signingFormat: draft.signingFormat } : {}),
      ...(draft.signCommits ? { signCommits: true } : {}),
      ...(draft.signTags ? { signTags: true } : {}),
    });
    close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t(profile ? "profiles.edit" : "profiles.new")}
      onSubmit={save}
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
        <Field
          label={t("profiles.label")}
          help={t("profiles.labelHelp")}
          error={isChecked && !label && t("required")}
        >
          <Input value={draft.label} onChange={(event) => set({ label: event.target.value })} />
        </Field>
        <Field label={t("everyday.user_name.label")} error={isChecked && !name && t("required")}>
          <Input value={draft.name ?? ""} onChange={(event) => set({ name: event.target.value })} />
        </Field>
        <Field label={t("everyday.user_email.label")} error={isChecked && !isEmail && t("wrongEmail")}>
          <Input value={draft.email ?? ""} onChange={(event) => set({ email: event.target.value })} />
        </Field>
        <Disclosure title={t("group.signing.title")} defaultOpen={Boolean(draft.signingKey)}>
          <Field inline label={t("everyday.gpg_format.label")}>
            <Select
              className="w-64"
              value={draft.signingFormat ?? "openpgp"}
              onValueChange={(signingFormat) => set({ signingFormat })}
              options={formats.map((value) => ({ value, label: t(`everyday.gpg_format.${value}`) }))}
            />
          </Field>
          <Field label={t("everyday.user_signingKey.label")} help={t("everyday.user_signingKey.help")}>
            <Input
              mono
              value={draft.signingKey ?? ""}
              onChange={(event) => set({ signingKey: event.target.value })}
            />
          </Field>
          <Checkbox
            checked={draft.signCommits ?? false}
            onCheckedChange={(signCommits) => set({ signCommits })}
            label={t("everyday.commit_gpgSign.label")}
          />
          <Checkbox
            checked={draft.signTags ?? false}
            onCheckedChange={(signTags) => set({ signTags })}
            label={t("everyday.tag_gpgSign.label")}
          />
        </Disclosure>
      </div>
    </Dialog>
  );
}
