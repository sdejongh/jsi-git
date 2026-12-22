import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AddSubmoduleOptions } from "@/bindings/AddSubmoduleOptions";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Disclosure,
  Explain,
  Field,
  Input,
  nameFromUrl,
  PathInput,
  useDialogHandle,
} from "@/components";
import type { RepoId } from "@/ipc/types";
import { add, addCommand, openAdd } from "./actions";

export interface AddSubmoduleForm {
  url: string;
  /** Null follows the address. */
  path: string | null;
  options: AddSubmoduleOptions;
}

export function AddSubmoduleDialog({
  repoId,
  initial = { url: "", path: null, options: {} },
}: {
  repoId: RepoId;
  initial?: AddSubmoduleForm;
}) {
  const { t } = useTranslation("submodules");
  const { open, close } = useDialogHandle();
  const [form, setForm] = useState(initial);
  const change = (values: Partial<AddSubmoduleForm>) => setForm({ ...form, ...values });
  const { options } = form;
  const setOptions = (values: AddSubmoduleOptions) => change({ options: { ...options, ...values } });
  const url = form.url.trim();
  const path = (form.path ?? nameFromUrl(url)).trim().replace(/^[/\\]+|[/\\]+$/g, "");
  const ready = url !== "" && path !== "";
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("add.title")}
      onSubmit={() => {
        if (!ready) return;
        close();
        void add(repoId, url, path, options).then((added) => {
          if (!added) void openAdd(repoId, form);
        });
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("add.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("add.explain")}</Explain>
        <Field label={t("url")} help={t("add.urlHelp")} required>
          <PathInput
            kind="folder"
            title={t("add.choose")}
            value={form.url}
            placeholder="https://example.org/team/library.git"
            onChange={(value) => change({ url: value })}
          />
        </Field>
        <Field label={t("add.path")} help={t("add.pathHelp")} required>
          <Input
            mono
            value={form.path ?? path}
            placeholder="vendor/library"
            onChange={({ target }) => change({ path: target.value })}
          />
        </Field>
        <Disclosure defaultOpen={false}>
          <Field label={t("branch")} help={t("branchHelp")} optional>
            <Input
              mono
              value={options.branch ?? ""}
              onChange={({ target }) => setOptions({ branch: target.value.trim() || undefined })}
            />
          </Field>
          <Field label={t("add.name")} help={t("add.nameHelp")} optional>
            <Input
              mono
              value={options.name ?? ""}
              placeholder={path}
              onChange={({ target }) => setOptions({ name: target.value.trim() || undefined })}
            />
          </Field>
          <Field label={t("depth")} help={t("depthHelp")} inline>
            <Input
              type="number"
              min={1}
              className="w-24"
              value={options.depth ?? ""}
              onChange={({ target }) => setOptions({ depth: Number(target.value) || undefined })}
            />
          </Field>
          <Checkbox
            checked={options.force ?? false}
            onCheckedChange={(force) => setOptions({ force })}
            label={t("add.force")}
            help={t("add.forceHelp")}
          />
        </Disclosure>
        <CommandPreview command={addCommand(url, path, options)} />
      </div>
    </Dialog>
  );
}
