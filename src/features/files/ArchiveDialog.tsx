import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ArchiveFormat } from "@/bindings/ArchiveFormat";
import type { RepoPath } from "@/bindings/RepoPath";
import {
  Button,
  CommandPreview,
  Dialog,
  displayPath,
  Field,
  formatCommand,
  Input,
  Select,
  useDialogHandle,
} from "@/components";
import { RevisionPicker, revisionName } from "@/components/code";
import { getAppContext } from "@/extensions";
import { archiveFiles } from "@/ipc/files";
import type { RepoId } from "@/ipc/types";
import { Destination, destinationOf, type Place } from "./Destination";
import { writeOutside } from "./writeFile";

const extensions: Record<ArchiveFormat, string> = { zip: "zip", tar: "tar", tarGz: "tar.gz" };
const formats: Record<ArchiveFormat, string> = { zip: "zip", tar: "tar", tarGz: "tar.gz" };

export function ArchiveDialog({
  repoId,
  revision: initial,
  folder,
}: {
  repoId: RepoId;
  /** Null when asked from the working tree: an archive holds a commit. */
  revision: string | null;
  folder?: RepoPath;
}) {
  const { t } = useTranslation("files");
  const { open, close } = useDialogHandle();
  const [revision, setRevision] = useState(initial ?? "HEAD");
  const [format, setFormat] = useState<ArchiveFormat>("zip");
  const [prefix, setPrefix] = useState("");
  const [place, setPlace] = useState<Place>({ folder: "", name: null });
  const project = getAppContext().repo?.name ?? "project";
  const proposed = `${project}-${revisionName(revision).replaceAll("/", "-")}.${extensions[format]}`;
  const destination = destinationOf(place, proposed);
  const isReady = place.folder !== "" && place.name !== "";
  const command = formatCommand(
    "archive",
    `--format=${formats[format]}`,
    prefix && `--prefix=${prefix.replace(/\/+$/, "")}/`,
    `--output=${isReady ? displayPath(destination) : "<file>"}`,
    revision,
    folder !== undefined && "--",
    folder !== undefined && displayPath(folder),
  );
  const run = async () => {
    const done = await writeOutside({
      repoId,
      title: t("export.running"),
      command,
      destination,
      success: t("export.done"),
      write: (overwrite, opId) =>
        archiveFiles(
          repoId,
          revision,
          destination,
          { format, overwrite, prefix: prefix || undefined, paths: folder === undefined ? [] : [folder] },
          overwrite,
          opId,
        ),
    });
    if (done) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={
        folder === undefined ? t("export.title") : t("export.folderTitle", { folder: displayPath(folder) })
      }
      description={t("export.description")}
      onSubmit={() => isReady && void run()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!isReady}>
            {t("export.confirm")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t("version")}>
            <RevisionPicker
              repoId={repoId}
              value={revision}
              onChange={(next) => next && setRevision(next)}
              label={t("version")}
            />
          </Field>
          <Field label={t("export.format")}>
            <Select
              value={format}
              onValueChange={setFormat}
              options={(["zip", "tarGz", "tar"] as const).map((value) => ({
                value,
                label: `.${extensions[value]}`,
              }))}
            />
          </Field>
        </div>
        <Destination place={place} proposed={proposed} onChange={setPlace} />
        <Field label={t("export.prefix")} help={t("export.prefixHelp")} optional>
          <Input mono value={prefix} onChange={(event) => setPrefix(event.target.value)} />
        </Field>
        <CommandPreview command={command} />
      </div>
    </Dialog>
  );
}
