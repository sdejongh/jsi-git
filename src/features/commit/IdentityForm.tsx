import i18n from "i18next";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GitIdentity } from "@/bindings/GitIdentity";
import { Button, Explain, Field, Input, Segmented } from "@/components";
import { runOperation } from "@/extensions";
import { setAuthor } from "@/ipc/commit";
import type { RepoId } from "@/ipc/types";
import { isEmail } from "./message";
import { useCommitSession } from "./store";

type Scope = "global" | "local";

/** Asks who is committing, where it is needed, the first time. */
export function IdentityForm({ repoId, identity }: { repoId: RepoId; identity: GitIdentity }) {
  const { t } = useTranslation("commit");
  const [name, setName] = useState(identity.name?.value ?? "");
  const [email, setEmail] = useState(identity.email?.value ?? "");
  const [scope, setScope] = useState<Scope>("global");
  const [isChecked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const isNameValid = name.trim() !== "" && !/[<>\n]/.test(name);
  const isEmailValid = isEmail(email.trim());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (!isNameValid || !isEmailValid || busy) return;
    setBusy(true);
    await runOperation({
      repoId,
      title: i18n.t("commit:identity.saving"),
      run: () => setAuthor(repoId, scope, { name: name.trim(), email: email.trim() }),
      success: i18n.t("commit:identity.saved", { name: name.trim() }),
      refresh: ["config"],
    });
    useCommitSession.getState().setProblem(repoId, null);
    setBusy(false);
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      noValidate
      aria-label={t("identity.title")}
      className="flex flex-col gap-3 rounded-control border border-line bg-canvas p-3 compact:gap-2 compact:p-2"
    >
      <div>
        <h3 className="font-semibold">{t("identity.title")}</h3>
        <Explain className="mt-0.5">{t("identity.guidance")}</Explain>
      </div>
      <div className="grid @min-[460px]:grid-cols-2 gap-3 compact:gap-2">
        <Field label={t("identity.name")} error={isChecked && !isNameValid && t("identity.nameError")}>
          <Input value={name} autoComplete="name" onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={t("identity.email")} error={isChecked && !isEmailValid && t("identity.emailError")}>
          <Input
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented<Scope>
          label={t("identity.scope")}
          value={scope}
          onValueChange={setScope}
          options={[
            { value: "global", label: t("identity.global") },
            { value: "local", label: t("identity.local") },
          ]}
        />
        <Button type="submit" variant="primary" loading={busy}>
          {t("identity.save")}
        </Button>
      </div>
    </form>
  );
}
