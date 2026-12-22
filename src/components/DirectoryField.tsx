import { FolderOpen } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { pickDirectory } from "@/ipc/app";
import { Button } from "./Button";
import { Input } from "./Input";

/** Whether a path starts from the root of a disk, as the backend asks. */
export const isAbsolutePath = (path: string) => /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(path.trim());

/** A folder and a file name, with the separator that the folder uses. */
export function joinPath(directory: string, name: string): string {
  const separator = directory.includes("\\") && !directory.includes("/") ? "\\" : "/";
  return `${directory.replace(/[\\/]+$/, "")}${separator}${name}`;
}

export interface DirectoryFieldProps {
  label: string;
  help?: string;
  value: string;
  onChange: (value: string) => void;
  /** Turns the folder chosen in the dialog of the system into the value, such as a file inside it. */
  fromDirectory?: (directory: string) => string;
  optional?: boolean;
}

/** A path on this computer, typed or chosen with the folder dialog of the system. */
export function DirectoryField({
  label,
  help,
  value,
  onChange,
  fromDirectory = (directory) => directory,
  optional = false,
}: DirectoryFieldProps) {
  const { t } = useTranslation("components");
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium text-base">
        {label}
        {optional && <span className="ml-1.5 font-normal text-sm text-subtle">{t("optional")}</span>}
      </label>
      <div className="flex gap-2">
        <Input
          mono
          id={id}
          aria-describedby={help ? `${id}-help` : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button
          icon={FolderOpen}
          onClick={async () => {
            const directory = await pickDirectory(label);
            if (directory) onChange(fromDirectory(directory));
          }}
        >
          {t("chooseFolder")}
        </Button>
      </div>
      {help && (
        <p id={`${id}-help`} className="text-pretty text-muted text-sm">
          {help}
        </p>
      )}
    </div>
  );
}
