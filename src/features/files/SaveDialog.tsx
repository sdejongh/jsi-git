import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RepoPath } from "@/bindings/RepoPath";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  displayPath,
  formatCommand,
  quoteArgument,
  useDialogHandle,
} from "@/components";
import { revisionName } from "@/components/code";
import { saveFile } from "@/ipc/files";
import type { RepoId } from "@/ipc/types";
import { Destination, destinationOf, type Place } from "./Destination";
import { nameOf } from "./entries";
import { writeOutside } from "./writeFile";

export function SaveDialog({ repoId, revision, path }: { repoId: RepoId; revision: string; path: RepoPath }) {
  const { t } = useTranslation("files");
  const { open, close } = useDialogHandle();
  const [place, setPlace] = useState<Place>({ folder: "", name: null });
  const [filters, setFilters] = useState(false);
  const proposed = nameOf(path);
  const destination = destinationOf(place, proposed);
  const isReady = place.folder !== "" && place.name !== "";
  const command = `${formatCommand("cat-file", filters ? "--filters" : "blob", `${revision}:${displayPath(path)}`)} > ${isReady ? quoteArgument(displayPath(destination)) : "<file>"}`;
  const save = async () => {
    const done = await writeOutside({
      repoId,
      title: t("save.running", { name: displayPath(proposed) }),
      command,
      destination,
      success: t("save.done"),
      write: (overwrite, opId) =>
        saveFile(repoId, revision, path, destination, { filters, overwrite }, overwrite, opId),
    });
    if (done) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("save.title")}
      description={t("save.description", { path: displayPath(path), revision: revisionName(revision) })}
      onSubmit={() => isReady && void save()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!isReady}>
            {t("save.confirm")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Destination place={place} proposed={proposed} onChange={setPlace} />
        <Checkbox
          checked={filters}
          onCheckedChange={setFilters}
          label={t("save.filters")}
          help={t("save.filtersHelp")}
        />
        <CommandPreview command={command} />
      </div>
    </Dialog>
  );
}
