import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, Field, Input, useDialogHandle } from "@/components";
import { type Hosted, hostOf, ProtocolField, useProtocol } from "@/components/forge";
import { nameProblem } from "@/components/refs";
import { useRemotes } from "@/ipc/remote";
import { allowGit, fork } from "./actions";
import { OwnerSelect } from "./OwnerSelect";
import { toRepositoryName } from "./PublishDialog";

/** Makes a copy of a repository on the platform, to propose changes without the right to push. */
export function ForkDialog({ hosted }: { hosted: Hosted }) {
  const { t } = useTranslation("forge");
  const { open, close } = useDialogHandle();
  const { account, repo } = hosted;
  const { data: remotes = [] } = useRemotes(hosted.repoId);
  const [owner, setOwner] = useState<string | null>(null);
  const [name, setName] = useState(repo.name);
  const [remote, setRemote] = useState("fork");
  const [protocol, setProtocol] = useProtocol();
  const [useToken, setUseToken] = useState(false);
  const problem =
    remote === ""
      ? null
      : nameProblem(
          remote,
          remotes.map((item) => item.name),
        );
  const isSame = (owner ?? account.login) === repo.owner && name === repo.name;
  const ready = name !== "" && remote !== "" && problem === null && !isSame;
  const submit = async () => {
    if (!ready) return;
    close();
    if (useToken && protocol === "https") await allowGit(account);
    await fork(hosted, owner, name, remote, protocol);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("fork.title", { name: `${repo.owner}/${repo.name}` })}
      description={t("fork.help", { host: hostOf(account.webUrl) })}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("fork.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 compact:gap-3">
        <OwnerSelect account={account} value={owner} onChange={setOwner} />
        {account.capabilities.forkWithName && (
          <Field label={t("publish.name")} error={isSame ? t("fork.same") : undefined}>
            <Input mono value={name} onChange={(event) => setName(toRepositoryName(event.target.value))} />
          </Field>
        )}
        <ProtocolField
          account={account}
          protocol={protocol}
          onProtocol={setProtocol}
          useToken={useToken}
          onUseToken={setUseToken}
        />
        <Field
          label={t("publish.remote")}
          help={t("fork.remoteHelp")}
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
      </div>
    </Dialog>
  );
}
