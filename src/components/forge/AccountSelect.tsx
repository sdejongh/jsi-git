import { UserPlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import type { Repository } from "@/bindings/forge/Repository";
import { useViewPreference } from "@/stores/settings";
import { Button } from "../Button";
import { Field } from "../Field";
import { openDialog } from "../overlays";
import { Select } from "../Select";
import { Checkbox, Segmented } from "../Toggle";
import { AccountDialog } from "./AccountDialog";
import { hostOf, platformNames } from "./platforms";

/** Which account to use, and the way to add one. */
export function AccountSelect({
  accounts,
  value,
  onChange,
}: {
  accounts: readonly ForgeAccountInfo[];
  value: string | undefined;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation("forge");
  const add = async () => {
    const id = await openDialog<string>(<AccountDialog />);
    if (id) onChange(id);
  };
  return (
    <div className="flex gap-2">
      <Select<string>
        className="min-w-0 flex-1"
        label={t("account.label")}
        value={value}
        onValueChange={onChange}
        options={accounts.map(({ id, login, platform, webUrl }) => ({
          value: id,
          label: `${login} · ${hostOf(webUrl)}`,
          description: platformNames[platform],
        }))}
      />
      <Button icon={UserPlus} onClick={() => void add()}>
        {t("account.addShort")}
      </Button>
    </div>
  );
}

export type Protocol = "https" | "ssh";
export const useProtocol = () => useViewPreference<Protocol>("forge.protocol", "https");

export const addressOf = (repository: Repository, protocol: Protocol): string =>
  protocol === "ssh" ? repository.cloneUrlSsh : repository.cloneUrlHttps;

/**
 * How git reaches the server, and whether it may use the token of the account to sign in. Without
 * `onUseToken`, the screen says it in its own way.
 */
export function ProtocolField({
  account,
  protocol,
  onProtocol,
  useToken,
  onUseToken,
}: {
  account: ForgeAccountInfo | undefined;
  protocol: Protocol;
  onProtocol: (protocol: Protocol) => void;
  useToken?: boolean;
  onUseToken?: (allowed: boolean) => void;
}) {
  const { t } = useTranslation("forge");
  return (
    <>
      <Field label={t("protocol.label")} help={t(`protocol.${protocol}Help`)}>
        <Segmented<Protocol>
          label={t("protocol.label")}
          value={protocol}
          onValueChange={onProtocol}
          options={[
            { value: "https", label: "HTTPS" },
            { value: "ssh", label: "SSH" },
          ]}
        />
      </Field>
      {onUseToken && protocol === "https" && account && !account.useForGit && (
        <Checkbox
          checked={useToken ?? false}
          onCheckedChange={onUseToken}
          label={t("account.forGit")}
          help={t("account.forGitHelp", { host: hostOf(account.webUrl) })}
        />
      )}
    </>
  );
}
