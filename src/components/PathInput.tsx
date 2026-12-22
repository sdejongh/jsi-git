import { FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { pickDirectory, pickFile, pickSaveFile } from "@/ipc/app";
import { Button } from "./Button";
import { Input } from "./Input";

export interface PathInputProps {
  value: string;
  onChange: (path: string) => void;
  /** What the button chooses. "save" is a file that may not exist yet. */
  kind: "folder" | "file" | "save";
  /** Title of the window of the system. */
  title: string;
  /** For "save": the name proposed. */
  fileName?: string;
  /** Turns the folder chosen into the path to use, for a folder that will be created in it. */
  within?: (folder: string) => string;
  placeholder?: string;
}

/** An absolute path on this computer, typed or chosen in the window of the system. */
export function PathInput({
  value,
  onChange,
  kind,
  title,
  fileName = "",
  within,
  placeholder,
}: PathInputProps) {
  const { t } = useTranslation("components");
  const choose = async () => {
    const path = await (kind === "folder"
      ? pickDirectory(title)
      : kind === "file"
        ? pickFile(title)
        : pickSaveFile(title, fileName));
    if (path !== null) onChange(within ? within(path) : path);
  };
  return (
    <div className="flex gap-2">
      <Input mono value={value} placeholder={placeholder} onChange={({ target }) => onChange(target.value)} />
      <Button icon={FolderOpen} onClick={() => void choose()}>
        {t("choosePath")}
      </Button>
    </div>
  );
}
