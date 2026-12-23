import {
  CloudOff,
  ExternalLink,
  Hourglass,
  KeyRound,
  Link2,
  RotateCw,
  ServerOff,
  UserPlus,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import type { HostedRemote } from "@/bindings/HostedRemote";
import { hasCommand, reportError, runCommand } from "@/extensions/actions";
import { describeError, normalizeError } from "@/ipc/errors";
import { accountsChanged, linkHost, listAccounts, useAccounts } from "@/ipc/forge";
import type { RepoId } from "@/ipc/types";
import { Button } from "../Button";
import { Banner, EmptyState, ErrorState, SkeletonRows } from "../Feedback";
import { openDialog } from "../overlays";
import type { IconType } from "../types";
import { AccountDialog, LinkHostDialog, TokenDialog } from "./AccountDialog";
import { type Hosted, type Hosting, useHosting } from "./hosted";
import { hostOf, permissionsOf, platformNames, tokenPage } from "./platforms";
import { browse } from "./run";

const icons: Record<string, IconType> = {
  forgeNoToken: KeyRound,
  forgeUnauthorized: KeyRound,
  forgeForbidden: KeyRound,
  forgeRateLimited: Hourglass,
  forgeNetwork: CloudOff,
  forgeNotFound: ServerOff,
};

/** Why a platform refused, and what to do about it. */
export function ForgeProblem({
  error: cause,
  account,
  onRetry,
}: {
  error: unknown;
  account: ForgeAccountInfo;
  onRetry: () => void;
}) {
  const { t, i18n } = useTranslation("forge");
  const error = normalizeError(cause);
  if (!error.kind.startsWith("forge")) return <ErrorState error={error} onRetry={onRetry} />;
  const { title, help } = describeError(error);
  const { forge } = error;
  const names = {
    login: account.login,
    host: hostOf(account.webUrl),
    platform: platformNames[account.platform],
  };
  const needsToken = ["forgeNoToken", "forgeUnauthorized", "forgeForbidden"].includes(error.kind);
  const resetAt = forge?.kind === "rateLimited" ? forge.resetAt : null;
  const scopes =
    forge?.kind === "forbidden" && forge.requiredScopes.length > 0
      ? forge.requiredScopes
      : permissionsOf[account.platform];
  return (
    <EmptyState
      icon={icons[error.kind] ?? ServerOff}
      title={title}
      description={
        <>
          {help} {t("problem.account", names)}
          {error.kind === "forgeForbidden" && <> {t("problem.scopes", { scopes: scopes.join(", ") })}</>}
          {resetAt !== null && (
            <>
              {" "}
              {t("problem.resetAt", {
                time: new Date(resetAt * 1000).toLocaleTimeString(i18n.language, { timeStyle: "short" }),
              })}
            </>
          )}
          {forge && (
            <code className="mt-3 block max-h-32 select-text overflow-auto whitespace-pre-wrap break-words rounded-control bg-sunken p-2.5 text-left text-sm">
              {forge.message}
            </code>
          )}
        </>
      }
      actions={
        <>
          {needsToken && (
            <>
              <Button
                variant="primary"
                icon={KeyRound}
                onClick={() => void openDialog(<TokenDialog account={account} />)}
              >
                {t("token.replace")}
              </Button>
              <Button
                icon={ExternalLink}
                onClick={() => void browse(tokenPage(account.platform, account.webUrl))}
              >
                {t("token.create", names)}
              </Button>
            </>
          )}
          <Button icon={RotateCw} onClick={onRetry}>
            {t("components:retry")}
          </Button>
        </>
      }
    />
  );
}

/** What was read before is still on screen, but could not be read again. */
export function StaleNotice({
  error,
  updatedAt,
  onRetry,
}: {
  error: unknown;
  updatedAt: number;
  onRetry: () => void;
}) {
  const { t, i18n } = useTranslation("forge");
  if (!error) return null;
  const { title } = describeError(normalizeError(error));
  return (
    <Banner
      tone="warning"
      title={title}
      actions={
        <Button size="sm" icon={RotateCw} onClick={onRetry}>
          {t("components:retry")}
        </Button>
      }
    >
      {t("problem.stale", {
        time: new Date(updatedAt).toLocaleTimeString(i18n.language, { timeStyle: "short" }),
      })}
    </Banner>
  );
}

function NoAccount({ remotes, what }: { remotes: HostedRemote[]; what: string }) {
  const { t } = useTranslation("forge");
  const { data: accounts = [] } = useAccounts();
  const [remote] = remotes;
  const host = remote?.host ?? "";
  // The account asked for here is for this repository. Its server can have another name than the one of the
  // remote, such as an SSH alias: without the link, the question would still be there, as if nothing was added.
  const add = async () => {
    const id = await openDialog<string>(
      <AccountDialog platform={remote?.platform ?? undefined} webUrl={remote?.webUrl ?? undefined} />,
    );
    if (!id || host === "") return;
    try {
      const added = (await listAccounts()).find((account) => account.id === id);
      if (!added || hostOf(added.webUrl) === host) return;
      await linkHost(host, id);
      await accountsChanged(id);
    } catch (error) {
      reportError(error);
    }
  };
  return (
    <EmptyState
      icon={UserPlus}
      title={t("noAccount.title", { host })}
      description={t("noAccount.help", { host, what })}
      guidance={t("noAccount.guidance")}
      actions={
        <>
          <Button variant="primary" icon={UserPlus} onClick={() => void add()}>
            {t("account.add")}
          </Button>
          {accounts.length > 0 && (
            <Button icon={Link2} onClick={() => void openDialog(<LinkHostDialog host={host} />)}>
              {t("link.open")}
            </Button>
          )}
        </>
      }
    />
  );
}

function NoRemote({ repoId, what }: { repoId: RepoId; what: string }) {
  const { t } = useTranslation("forge");
  return (
    <EmptyState
      icon={CloudOff}
      title={t("noRemote.title")}
      description={t("noRemote.help", { what })}
      actions={
        hasCommand("forge.publish") && (
          <Button variant="primary" onClick={() => void runCommand("forge.publish", repoId)}>
            {t("publish.open")}
          </Button>
        )
      }
    />
  );
}

/** Shows its content once the repository of the platform is known, and otherwise what is missing. */
export function WithHosting({
  repoId,
  what,
  children,
}: {
  repoId: RepoId;
  /** What the screen shows, such as "the pull requests". */
  what: string;
  children: (hosted: Hosted, choices: Hosted[]) => ReactNode;
}) {
  const hosting: Hosting = useHosting(repoId);
  switch (hosting.type) {
    case "loading":
      return <SkeletonRows />;
    case "error":
      return <ErrorState error={hosting.error} onRetry={hosting.retry} />;
    case "noRemote":
      return <NoRemote repoId={repoId} what={what} />;
    case "noAccount":
      return <NoAccount remotes={hosting.remotes} what={what} />;
    case "ready":
      return children(hosting.hosted, hosting.choices);
  }
}
