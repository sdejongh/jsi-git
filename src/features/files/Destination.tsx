import { FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, displayPath, Field, Input } from "@/components";
import { pickSaveFile } from "@/ipc/files";

/** Where to write a new file: chosen with the dialog of the system, or typed. */
export function Destination({
  value,
  proposed,
  onChange,
}: {
  value: string;
  /** The name the dialog offers. */
  proposed: string;
  onChange: (path: string) => void;
}) {
  const { t } = useTranslation("files");
  return (
    <Field label={t("destination.file")}>
      <div className="flex gap-2">
        <Input
          mono
          value={displayPath(value)}
          placeholder={t("destination.fileHelp")}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1"
        />
        <Button
          icon={FolderOpen}
          onClick={async () => {
            const path = await pickSaveFile(t("destination.pick"), proposed);
            if (path !== null) onChange(path);
          }}
        >
          {t("destination.choose")}
        </Button>
      </div>
    </Field>
  );
}
