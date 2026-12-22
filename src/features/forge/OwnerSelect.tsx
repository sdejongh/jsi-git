import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import { Field, Select } from "@/components";
import { describeError, normalizeError } from "@/ipc/errors";
import { listOwners } from "@/ipc/forge";

/** Where to create a repository: the space of the user, or an organisation. Null is the user. */
export function OwnerSelect({
  account,
  value,
  onChange,
}: {
  account: ForgeAccountInfo;
  value: string | null;
  onChange: (owner: string | null) => void;
}) {
  const { t } = useTranslation("forge");
  const { data, error } = useQuery({
    queryKey: ["forge", account.id, "owners"],
    queryFn: () => listOwners(account.id),
    staleTime: 300_000,
  });
  // Without the list, the space of the user is always possible.
  const problem = error && `${t("owner.failed")} ${describeError(normalizeError(error)).title}`;
  return (
    <Field label={t("owner.label")} help={problem || (data?.truncated ? t("truncated") : undefined)}>
      <Select<string>
        value={value ?? account.login}
        onValueChange={(owner) => onChange(owner === account.login ? null : owner)}
        options={[
          { value: account.login, label: account.login, description: t("owner.me") },
          ...(data?.items ?? []).map(({ login, name }) => ({
            value: login,
            label: login,
            description: name && name !== login ? name : undefined,
          })),
        ]}
      />
    </Field>
  );
}
