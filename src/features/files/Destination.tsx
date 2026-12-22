import { FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, displayPath, Field, Input } from "@/components";
import { pickDirectory } from "@/ipc/app";

export interface Place {
  folder: string;
  /** Null while the proposed name is kept, whatever bytes it holds. */
  name: string | null;
}

export const destinationOf = ({ folder, name }: Place, proposed: string) =>
  `${folder.replace(/[\\/]+$/, "")}/${name ?? proposed}`;

/** A folder chosen with the system, and the name of the file to make there. */
export function Destination({
  place,
  proposed,
  onChange,
}: {
  place: Place;
  proposed: string;
  onChange: (place: Place) => void;
}) {
  const { t } = useTranslation("files");
  return (
    <>
      <Field label={t("destination.folder")}>
        <div className="flex gap-2">
          <Input
            mono
            value={displayPath(place.folder)}
            placeholder={t("destination.folderHelp")}
            onChange={(event) => onChange({ ...place, folder: event.target.value })}
          />
          <Button
            icon={FolderOpen}
            onClick={async () => {
              const folder = await pickDirectory(t("destination.pick"));
              if (folder !== null) onChange({ ...place, folder });
            }}
          >
            {t("destination.choose")}
          </Button>
        </div>
      </Field>
      <Field label={t("destination.name")}>
        <Input
          mono
          value={place.name ?? displayPath(proposed)}
          onChange={(event) => onChange({ ...place, name: event.target.value })}
        />
      </Field>
    </>
  );
}
