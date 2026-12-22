import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  CommandPreview,
  Dialog,
  Field,
  isAbsolutePath,
  joinPath,
  PathInput,
  splitPath,
  useDialogHandle,
} from "@/components";
import { clone, cloneCommand } from "./actions";

/** A new repository from the file, next to it unless told otherwise. */
export function CloneDialog({ file, branch }: { file: string; branch: string | null }) {
  const { t } = useTranslation("bundles");
  const { open, close } = useDialogHandle();
  const { folder, name } = splitPath(file);
  const project = name.replace(/\.[^.]*$/, "");
  const [path, setPath] = useState(joinPath(folder, project === name ? `${name}-clone` : project));
  const ready = isAbsolutePath(path);
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("clone.title")}
      description={t("clone.help")}
      onSubmit={() => {
        if (!ready) return;
        close();
        void clone(file, path.trim(), branch);
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("clone.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("clone.path")} help={t("clone.pathHelp")} required>
          <PathInput
            kind="folder"
            title={t("clone.choose")}
            value={path}
            onChange={setPath}
            within={(chosen) => joinPath(chosen, project)}
          />
        </Field>
        <CommandPreview command={cloneCommand(file, path.trim(), branch)} />
      </div>
    </Dialog>
  );
}
