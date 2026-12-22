import i18n from "i18next";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CheckedForgeAccount } from "@/bindings/CheckedForgeAccount";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import type { PlatformKind } from "@/bindings/forge/PlatformKind";
import { reportError } from "@/extensions/actions";
import { useKeyringProblem } from "@/ipc/credential";
import { describeError, type GitError, normalizeError } from "@/ipc/errors";
import {
  accountsChanged,
  addAccount,
  detectPlatform,
  linkHost,
  replaceToken,
  useAccounts,
} from "@/ipc/forge";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { Banner } from "../Feedback";
import { Field } from "../Field";
import { Input } from "../Input";
import { useDialogHandle, useIsOnlyDialog } from "../overlays";
import { RadioList } from "../RadioList";
import { toast } from "../Toast";
import { Checkbox, Segmented } from "../Toggle";
import {
  hostOf,
  isInsecure,
  permissionsOf,
  platformNames,
  platforms,
  publicServers,
  toAddress,
  tokenPage,
} from "./platforms";
import { browse } from "./run";

/** A platform can answer with a long text: one line of it is enough next to a field. */
function explain(error: GitError): string {
  const { title, help } = describeError(error);
  const said = error.forge?.message;
  return [`${title}.`, help, said && `(${said.slice(0, 160)})`].filter(Boolean).join(" ");
}

function TokenField({
  platform,
  webUrl,
  value,
  onChange,
  error,
}: {
  platform: PlatformKind;
  webUrl: string;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  const { t } = useTranslation("forge");
  return (
    <div className="flex flex-col gap-2">
      <Field label={t("token.label")} required help={t("token.help")} error={error}>
        <Input
          mono
          type="password"
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
      <div className="rounded-control border border-line bg-sunken px-3 py-2.5 text-sm">
        <p className="text-pretty text-muted">
          {t(`token.steps.${platform}`)}{" "}
          <span className="text-fg">
            {permissionsOf[platform].map((scope) => (
              <code key={scope} className="mr-1.5 whitespace-nowrap">
                {scope}
              </code>
            ))}
          </span>
        </p>
        <Button
          size="sm"
          icon={ExternalLink}
          className="mt-2"
          disabled={webUrl === ""}
          onClick={() => void browse(tokenPage(platform, webUrl))}
        >
          {t("token.create", { host: hostOf(webUrl) || platformNames[platform] })}
        </Button>
      </div>
    </div>
  );
}

/** Says that it is done, and which screens will be refused all the same. */
function announce({ login, missingScopes }: CheckedForgeAccount, host: string, title: string): void {
  const isMissing = missingScopes.length > 0;
  toast({
    tone: isMissing ? "info" : "success",
    title,
    description: isMissing
      ? i18n.t("forge:token.missing", { scopes: missingScopes.join(", ") })
      : `${login} · ${host}`,
  });
}

/** Adds an account with an access token. Gives its id. */
export function AccountDialog({
  platform: initialPlatform,
  webUrl: initialUrl,
}: {
  platform?: PlatformKind;
  webUrl?: string;
}) {
  const { t } = useTranslation("forge");
  const { open, close } = useDialogHandle<string>();
  const isAlone = useIsOnlyDialog();
  const keyringProblem = useKeyringProblem();
  const [platform, setPlatform] = useState<PlatformKind>(initialPlatform ?? "github");
  // Undefined follows the platform.
  const [typed, setTyped] = useState<string | undefined>(initialUrl);
  const [token, setToken] = useState("");
  const [forGit, setForGit] = useState(false);
  const [insecure, setInsecure] = useState(false);
  const [detected, setDetected] = useState<PlatformKind | null>(null);
  const [error, setError] = useState<GitError>();
  const [busy, setBusy] = useState(false);
  const webUrl = toAddress(typed ?? publicServers[platform]);
  const inClear = isInsecure(webUrl);
  const ready = webUrl !== "" && token.trim() !== "" && (!inClear || insecure);
  const isAddress =
    error !== undefined &&
    ["forgeAddress", "forgeNetwork", "forgeCertificate", "forgeUnexpected"].includes(error.kind);

  const detect = async () => {
    if (webUrl === "" || webUrl === publicServers[platform] || inClear) return;
    try {
      const found = await detectPlatform(webUrl, false);
      setError(undefined);
      setDetected(found);
      if (found) setPlatform(found);
    } catch (cause) {
      setError(normalizeError(cause));
    }
  };
  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const added = await addAccount({
        platform,
        webUrl,
        allowInsecureHttp: inClear && insecure,
        token: token.trim(),
        useForGit: forGit,
      });
      await accountsChanged(added.id);
      // Asked for by another dialog, it is selected there: a message would only cover its buttons.
      if (isAlone || added.missingScopes.length > 0) {
        announce(added, hostOf(webUrl), t("account.added", { login: added.login }));
      }
      close(added.id);
    } catch (cause) {
      setError(normalizeError(cause));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("account.addTitle")}
      description={t("account.addHelp")}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready} loading={busy}>
            {t("account.addSubmit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 compact:gap-3">
        {keyringProblem && (
          <Banner tone="danger" title={t("keyring.title")} className="rounded-control">
            {t("keyring.help")}
          </Banner>
        )}
        <Segmented<PlatformKind>
          label={t("account.platform")}
          value={platform}
          onValueChange={(value) => {
            setPlatform(value);
            setDetected(null);
          }}
          options={platforms.map((value) => ({ value, label: platformNames[value] }))}
        />
        <Field
          label={t("account.address")}
          help={
            detected ? t("account.detected", { platform: platformNames[detected] }) : t("account.addressHelp")
          }
          error={error && isAddress ? explain(error) : undefined}
        >
          <Input
            mono
            value={typed ?? publicServers[platform]}
            placeholder="https://git.example.org"
            onChange={(event) => setTyped(event.target.value)}
            onBlur={() => void detect()}
          />
        </Field>
        {inClear && (
          <Checkbox
            checked={insecure}
            onCheckedChange={setInsecure}
            label={t("account.insecure")}
            help={t("account.insecureHelp")}
          />
        )}
        <TokenField
          platform={platform}
          webUrl={webUrl}
          value={token}
          onChange={setToken}
          error={error && !isAddress ? explain(error) : undefined}
        />
        <Checkbox
          checked={forGit}
          onCheckedChange={setForGit}
          label={t("account.forGit")}
          help={t("account.forGitHelp", { host: hostOf(webUrl) || "…" })}
        />
      </div>
    </Dialog>
  );
}

/** Gives an account another token, when the old one expired or cannot do enough. */
export function TokenDialog({ account }: { account: ForgeAccountInfo }) {
  const { t } = useTranslation("forge");
  const { open, close } = useDialogHandle<boolean>();
  const [token, setToken] = useState("");
  const [error, setError] = useState<GitError>();
  const [busy, setBusy] = useState(false);
  const host = hostOf(account.webUrl);
  const submit = async () => {
    if (token.trim() === "" || busy) return;
    setBusy(true);
    try {
      const checked = await replaceToken(account.id, token.trim());
      close(true);
      await accountsChanged(account.id);
      announce(checked, host, t("token.replaced"));
    } catch (cause) {
      setError(normalizeError(cause));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("token.replaceTitle", { login: account.login, host })}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={token.trim() === ""} loading={busy}>
            {t("token.replace")}
          </Button>
        </>
      }
    >
      <TokenField
        platform={account.platform}
        webUrl={account.webUrl}
        value={token}
        onChange={setToken}
        error={error && explain(error)}
      />
    </Dialog>
  );
}

/** For a host whose name says nothing, such as another name of the server for SSH. */
export function LinkHostDialog({ host }: { host: string }) {
  const { t } = useTranslation("forge");
  const { open, close } = useDialogHandle();
  const { data: accounts = [] } = useAccounts();
  const [chosen, setChosen] = useState<string>();
  const accountId = chosen ?? accounts[0]?.id;
  const submit = async () => {
    if (!accountId) return;
    close();
    try {
      await linkHost(host, accountId);
      await accountsChanged();
    } catch (error) {
      reportError(error);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("link.title", { host })}
      description={t("link.help", { host })}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!accountId}>
            {t("link.submit")}
          </Button>
        </>
      }
    >
      <RadioList<string>
        label={t("link.account")}
        value={accountId ?? ""}
        onValueChange={setChosen}
        options={accounts.map(({ id, login, webUrl, platform }) => ({
          value: id,
          label: login,
          help: `${platformNames[platform]} · ${hostOf(webUrl)}`,
        }))}
      />
    </Dialog>
  );
}
