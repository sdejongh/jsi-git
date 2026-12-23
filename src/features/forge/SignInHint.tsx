import { useTranslation } from "react-i18next";
import { Banner, Button } from "@/components";
import type { Slots } from "@/extensions";
import { useAccounts } from "@/ipc/forge";
import { originOf, useAllowGit } from "./signIn";

/**
 * In the dialog where git asks for a user name: offers the account of that server instead. The answer is
 * the login; the password that git asks next comes from the keyring.
 */
export default function SignInHint({ request, reply }: Slots["prompt.signIn"]) {
  const { t } = useTranslation("forge");
  const { data: accounts = [] } = useAccounts();
  const { allow, busy } = useAllowGit();
  // Only if the backend accepts a stored secret for this question, and it did not just refuse one.
  if (!request.canRemember || request.isRetry) return null;
  const url = /^Username for '([^']+)':\s*$/.exec(request.message)?.[1];
  const origin = url ? originOf(url) : null;
  const here = accounts.filter((account) => originOf(account.webUrl) === origin);
  // With several accounts, the settings are the place to choose.
  const [account, ...others] = here.filter(({ hasToken }) => hasToken);
  if (!origin || !account || others.length > 0 || here.some(({ useForGit }) => useForGit)) return null;
  const use = async () => {
    if (await allow(account)) reply({ type: "value", value: account.login, remember: "no" });
  };
  return (
    <Banner
      title={t("signIn.hint", { login: account.login })}
      className="rounded-control"
      actions={
        <Button size="sm" loading={busy} onClick={() => void use()}>
          {t("signIn.allow")}
        </Button>
      }
    >
      {t("signIn.hintHelp")}
    </Banner>
  );
}
