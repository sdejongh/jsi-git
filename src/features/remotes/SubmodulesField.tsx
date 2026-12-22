import { useTranslation } from "react-i18next";
import type { RecurseSubmodules } from "@/bindings/RecurseSubmodules";
import { Field, Select } from "@/components";

const values = { push: ["check", "onDemand", "no"], fetch: ["onDemand", "yes", "no"] } as const;

/** What happens to submodules. Git decides from its configuration when nothing is chosen. */
export function SubmodulesField({
  kind,
  value,
  onChange,
}: {
  kind: keyof typeof values;
  value: RecurseSubmodules | undefined;
  onChange: (value: RecurseSubmodules | undefined) => void;
}) {
  const { t } = useTranslation("remotes");
  return (
    <Field label={t("submodules.label")}>
      <Select<RecurseSubmodules | "configured">
        value={value ?? "configured"}
        onValueChange={(next) => onChange(next === "configured" ? undefined : next)}
        options={[
          { value: "configured", label: t("submodules.configured") },
          ...values[kind].map((option) => ({ value: option, label: t(`submodules.${kind}.${option}`) })),
        ]}
      />
    </Field>
  );
}
