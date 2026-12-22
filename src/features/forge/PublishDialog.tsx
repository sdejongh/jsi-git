import { UserPlus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Visibility } from "@/bindings/forge/Visibility";
import {
  Button,
  CommandPreview,
  Dialog,
  Explain,
  Field,
  formatCommand,
  Input,
  RadioList,
  useDialogHandle,
} from "@/components";
import { AccountSelect, hostOf, ProtocolField, useProtocol } from "@/components/forge";
import { nameProblem } from "@/components/refs";
import { useAccounts } from "@/ipc/forge";
import { useRemotes } from "@/ipc/remote";
import type { Repository } from "@/ipc/types";
import { createAndAdd, openAccount } from "./actions";
import { OwnerSelect } from "./OwnerSelect";

/** Only what all the platforms accept in the name of a repository. */
export const toRepositoryName = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^[-.]+/, "");

/** Creates the repository on a platform. Gives the name of the new remote. */
export function PublishDialog({ repo }: { repo: Pick<Repository, "id" | "name" | "branch"> }) {
  const { t } = useTranslation("forge");
  const { open, close } = useDialogHandle<string>();
  const { data: known } = useAccounts();
  const accounts = known ?? [];
  const { data: remotes = [] } = useRemotes(repo.id);
  const [chosen, setChosen] = useState<string>();
  const account = accounts.find(({ id }) => id === chosen) ?? accounts[0];
  const [owner, setOwner] = useState<string | null>(null);
  const [name, setName] = useState(() => toRepositoryName(repo.name));
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<Visibility>("private");
  const [protocol, setProtocol] = useProtocol();
  const [useToken, setUseToken] = useState(false);
  const [typedRemote, setRemote] = useState<string>();
  const [busy, setBusy] = useState(false);
  const taken = remotes.map((remote) => remote.name);
  const remote = typedRemote ?? (taken.includes("origin") ? "publish" : "origin");
  const problem = remote === "" ? null : nameProblem(remote, taken);
  const ready = account !== undefined && name !== "" && remote !== "" && problem === null;
  const visibilities: Visibility[] = account?.capabilities.internalVisibility
    ? ["private", "internal", "public"]
    : ["private", "public"];

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const added = await createAndAdd(repo.id, {
      account,
      created: { name, owner, description: description.trim() || null, visibility, autoInit: false },
      remote,
      protocol,
      useToken: useToken && protocol === "https",
    });
    setBusy(false);
    // Otherwise the dialog stays, with what was typed.
    if (added) close(added);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("publish.title")}
      description={t("publish.help", { branch: repo.branch ?? "HEAD" })}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready} loading={busy}>
            {t(visibility === "public" ? "publish.submitPublic" : "publish.submit")}
          </Button>
        </>
      }
    >
      {!account ? (
        known && (
          <div className="flex flex-col items-start gap-3">
            <p className="text-pretty text-muted">{t("account.needed")}</p>
            <Button variant="primary" icon={UserPlus} onClick={() => void openAccount()}>
              {t("account.add")}
            </Button>
          </div>
        )
      ) : (
        <div className="flex flex-col gap-5 compact:gap-3">
          <Field label={t("account.label")}>
            <AccountSelect
              accounts={accounts}
              value={account.id}
              onChange={(id) => {
                setChosen(id);
                setOwner(null);
              }}
            />
          </Field>
          <OwnerSelect account={account} value={owner} onChange={setOwner} />
          <Field label={t("publish.name")} required>
            <Input mono value={name} onChange={(event) => setName(toRepositoryName(event.target.value))} />
          </Field>
          <Field label={t("publish.description")} optional>
            <Input value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
          <Field label={t("publish.visibility")}>
            <RadioList<Visibility>
              label={t("publish.visibility")}
              value={visibility}
              onValueChange={setVisibility}
              options={visibilities.map((value) => ({
                value,
                label: t(`visibility.${value}`),
                help: t(`visibility.${value}Help`),
              }))}
            />
          </Field>
          <ProtocolField
            account={account}
            protocol={protocol}
            onProtocol={setProtocol}
            useToken={useToken}
            onUseToken={setUseToken}
          />
          <Field
            label={t("publish.remote")}
            help={t("publish.remoteHelp")}
            error={
              problem ? t(problem === "taken" ? "publish.remoteTaken" : "publish.remoteInvalid") : undefined
            }
          >
            <Input
              mono
              className="max-w-60"
              value={remote}
              onChange={(event) => setRemote(event.target.value)}
            />
          </Field>
          <Explain>{t("publish.explain", { branch: repo.branch ?? "HEAD" })}</Explain>
          <CommandPreview
            command={formatCommand(
              "remote",
              "add",
              remote,
              `${protocol === "ssh" ? "ssh" : "https"}://${hostOf(account.webUrl)}/${owner ?? account.login}/${name}.git`,
            )}
          />
        </div>
      )}
    </Dialog>
  );
}
