import { ExternalLink, KeyRound, ShieldCheck, Trash2, UserPlus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/app/settings/SettingsSection";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import {
  Badge,
  Banner,
  Button,
  confirmDestructive,
  ErrorState,
  Field,
  openDialog,
  SkeletonRows,
  Switch,
  toast,
} from "@/components";
import { browse, hostOf, platformNames, TokenDialog, tokenPage } from "@/components/forge";
import { hasCommand, reportError } from "@/extensions";
import { useKeyringProblem } from "@/ipc/credential";
import { describeError, normalizeError } from "@/ipc/errors";
import {
  accountsChanged,
  checkAccount,
  linkHost,
  removeAccount,
  setUseForGit,
  useAccounts,
} from "@/ipc/forge";
import { useSettings } from "@/stores/settings";
import { openAccount } from "./actions";

/** The accounts of the user on hosting platforms. */
export default function AccountsPanel() {
  const { t } = useTranslation("forge");
  const { data: accounts, error, refetch } = useAccounts();
  const keyringProblem = useKeyringProblem();
  return (
    <>
      <SettingsSection
        title={t("accounts.title")}
        description={t(hasCommand("issues.create") ? "accounts.help" : "accounts.helpNoIssues")}
      >
        {keyringProblem && (
          <Banner tone="danger" title={t("keyring.title")} className="mb-4 rounded-control">
            {t("keyring.help")}
          </Banner>
        )}
        {error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : !accounts ? (
          <SkeletonRows count={2} />
        ) : (
          <>
            {accounts.length === 0 && (
              <p className="text-pretty text-muted">
                {t(hasCommand("issues.create") ? "accounts.none" : "accounts.noneNoIssues")}
              </p>
            )}
            <ul className="flex flex-col gap-3">
              {accounts.map((account) => (
                <Account key={account.id} account={account} />
              ))}
            </ul>
            <Button
              variant={accounts.length === 0 ? "primary" : "secondary"}
              icon={UserPlus}
              className="mt-4"
              onClick={() => void openAccount()}
            >
              {t("account.add")}
            </Button>
          </>
        )}
      </SettingsSection>
      <Hosts accounts={accounts ?? []} />
    </>
  );
}

type Check = { type: "running" } | { type: "ok"; missing: string[] } | { type: "failed"; error: unknown };

function Account({ account }: { account: ForgeAccountInfo }) {
  const { t } = useTranslation("forge");
  const [check, setCheck] = useState<Check>();
  const { id, login, name, platform, webUrl, hasToken, useForGit } = account;
  const host = hostOf(webUrl);
  const run = async () => {
    setCheck({ type: "running" });
    try {
      setCheck({ type: "ok", missing: (await checkAccount(id)).missingScopes });
    } catch (error) {
      setCheck({ type: "failed", error });
    }
  };
  const remove = async () => {
    const confirmed = await confirmDestructive({
      title: t("account.removeTitle", { login, host }),
      description: t("account.removeHelp", { host }),
      losses: [{ key: "token", label: t("account.token") }],
      lossesTitle: t("account.removeList"),
      confirmLabel: t("account.remove"),
    });
    if (!confirmed) return;
    try {
      await removeAccount(id);
      await accountsChanged(id);
      toast({
        tone: "success",
        title: t("account.removed", { login }),
        description: t("account.revoke", { host }),
        action: {
          label: t("account.revokeOpen"),
          onSelect: () =>
            void browse(
              tokenPage(platform, webUrl)
                .replace(/\?.*$/, "")
                .replace(/\/new$/, ""),
            ),
        },
      });
    } catch (error) {
      reportError(error);
    }
  };
  const allow = async (allowed: boolean) => {
    try {
      await setUseForGit(id, allowed);
      await accountsChanged();
    } catch (error) {
      reportError(error);
    }
  };
  return (
    <li className="rounded-panel border border-line bg-raised p-4 compact:p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 truncate font-semibold">{login}</span>
        {name && <span className="truncate text-muted">{name}</span>}
        <Badge>{platformNames[platform]}</Badge>
        <span className="truncate text-muted text-sm">{host}</span>
        {!hasToken && (
          <Badge tone="conflict" icon={KeyRound}>
            {t("account.noToken")}
          </Badge>
        )}
      </div>
      <Field inline label={t("account.forGit")} help={t("account.forGitHelp", { host })} className="mt-3">
        <Switch checked={useForGit} disabled={!hasToken} onCheckedChange={(value) => void allow(value)} />
      </Field>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" icon={ShieldCheck} loading={check?.type === "running"} onClick={() => void run()}>
          {t("account.check")}
        </Button>
        <Button
          size="sm"
          icon={KeyRound}
          variant={hasToken ? "secondary" : "primary"}
          onClick={async () => {
            if (await openDialog<boolean>(<TokenDialog account={account} />)) setCheck(undefined);
          }}
        >
          {t("token.replace")}
        </Button>
        <Button size="sm" icon={ExternalLink} onClick={() => void browse(webUrl)}>
          {t("openInBrowser")}
        </Button>
        <Button
          size="sm"
          variant="danger-ghost"
          icon={Trash2}
          className="ml-auto"
          onClick={() => void remove()}
        >
          {t("account.remove")}
        </Button>
      </div>
      <div aria-live="polite" className="text-sm empty:hidden">
        {check?.type === "ok" && (
          <p className="mt-2.5 text-pretty">
            {check.missing.length === 0 ? (
              <span className="text-added">{t("account.works")}</span>
            ) : (
              <span className="text-conflict">
                {t("token.missing", { scopes: check.missing.join(", ") })}
              </span>
            )}
          </p>
        )}
        {check?.type === "failed" && <Failure error={check.error} />}
      </div>
    </li>
  );
}

function Failure({ error }: { error: unknown }) {
  const { title, help } = describeError(normalizeError(error));
  return (
    <p className="mt-2.5 text-pretty">
      <span className="font-medium text-danger">{title}.</span> {help}
    </p>
  );
}

/** The hosts that the user linked to an account by hand. */
function Hosts({ accounts }: { accounts: readonly ForgeAccountInfo[] }) {
  const { t } = useTranslation("forge");
  const hosts = Object.entries(useSettings((state) => state.forge.hosts));
  if (hosts.length === 0) return null;
  const unlink = async (host: string) => {
    try {
      await linkHost(host, null);
      await accountsChanged();
    } catch (error) {
      reportError(error);
    }
  };
  return (
    <SettingsSection title={t("link.list")} description={t("link.listHelp")}>
      <ul className="divide-y divide-line">
        {hosts.map(([host, id]) => {
          const account = accounts.find((item) => item.id === id);
          return (
            <li key={host} className="flex items-center gap-3 py-1.5">
              <code className="min-w-0 flex-1 truncate">{host}</code>
              <span className="truncate text-muted text-sm">
                {account && `${account.login} · ${hostOf(account.webUrl)}`}
              </span>
              <Button size="sm" onClick={() => void unlink(host)}>
                {t("link.remove")}
              </Button>
            </li>
          );
        })}
      </ul>
    </SettingsSection>
  );
}
