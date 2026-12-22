import { FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, Field, Input } from "@/components";
import { pickDirectory } from "@/ipc/app";

export function DirectoryField({
  label,
  help,
  value,
  onChange,
}: {
  label: string;
  help?: string;
  value: string;
  onChange: (directory: string) => void;
}) {
  const { t } = useTranslation("patches");
  return (
    <div className="flex items-end gap-2">
      <Field label={label} help={help} className="min-w-0 flex-1">
        <Input mono value={value} onChange={(event) => onChange(event.target.value)} />
      </Field>
      <Button
        icon={FolderOpen}
        className={help ? "mb-6" : undefined}
        onClick={async () => {
          const directory = await pickDirectory(label);
          if (directory) onChange(directory);
        }}
      >
        {t("choose")}
      </Button>
    </div>
  );
}
