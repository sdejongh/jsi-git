import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Submodule } from "@/bindings/Submodule";
import type { SubmoduleUpdateMode } from "@/bindings/SubmoduleUpdateMode";
import type { UpdateSubmoduleOptions } from "@/bindings/UpdateSubmoduleOptions";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Disclosure,
  Field,
  Input,
  RadioList,
  Select,
  useDialogHandle,
} from "@/components";
import type { RepoId } from "@/ipc/types";
import { update, updateCommand } from "./actions";

/** Every option of an update, for one submodule or for all. */
export function UpdateDialog({ repoId, submodule }: { repoId: RepoId; submodule?: Submodule }) {
  const { t } = useTranslation("submodules");
  const { open, close } = useDialogHandle();
  const [options, setOptions] = useState<UpdateSubmoduleOptions>({ init: true, recursive: true });
  const set = (values: UpdateSubmoduleOptions) => setOptions({ ...options, ...values });
  const paths = submodule ? [submodule.path] : [];
  const numeric = (value: string) => Number(value) || undefined;
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={submodule ? t("update.title", { path: submodule.path }) : t("update.titleAll")}
      onSubmit={() => {
        close();
        void update(repoId, paths, options);
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("update.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("update.which")}>
          <RadioList
            label={t("update.which")}
            value={options.remote ? "latest" : "recorded"}
            onValueChange={(value) => set({ remote: value === "latest" })}
            options={[
              { value: "recorded", label: t("update.recorded"), help: t("update.recordedHelp") },
              { value: "latest", label: t("update.latest"), help: t("update.latestHelp") },
            ]}
          />
        </Field>
        <Field label={t("update.mode")} help={t(`update.${options.mode ?? "configured"}Help`)} inline>
          <Select<SubmoduleUpdateMode | "configured">
            className="w-56"
            value={options.mode ?? "configured"}
            onValueChange={(mode) => set({ mode: mode === "configured" ? undefined : mode })}
            options={(["configured", "checkout", "merge", "rebase"] as const).map((value) => ({
              value,
              label: t(`update.${value}`),
            }))}
          />
        </Field>
        <Checkbox
          checked={options.init ?? false}
          onCheckedChange={(init) => set({ init })}
          label={t("update.init")}
        />
        <Checkbox
          checked={options.recursive ?? false}
          onCheckedChange={(recursive) => set({ recursive })}
          label={t("update.recursive")}
        />
        <Disclosure defaultOpen={false}>
          <Checkbox
            checked={options.force ?? false}
            onCheckedChange={(force) => set({ force })}
            label={t("update.force")}
            help={t("update.forceHelp")}
          />
          <Checkbox
            checked={options.noFetch ?? false}
            onCheckedChange={(noFetch) => set({ noFetch })}
            label={t("update.noFetch")}
            help={t("update.noFetchHelp")}
          />
          <Checkbox
            checked={options.singleBranch ?? false}
            onCheckedChange={(singleBranch) => set({ singleBranch })}
            label={t("update.singleBranch")}
          />
          <Field label={t("depth")} help={t("depthHelp")} inline>
            <Input
              type="number"
              min={1}
              className="w-24"
              value={options.depth ?? ""}
              onChange={({ target }) => set({ depth: numeric(target.value) })}
            />
          </Field>
          <Field label={t("update.jobs")} inline>
            <Input
              type="number"
              min={1}
              className="w-24"
              value={options.jobs ?? ""}
              onChange={({ target }) => set({ jobs: numeric(target.value) })}
            />
          </Field>
        </Disclosure>
        <CommandPreview command={updateCommand(paths, options)} />
      </div>
    </Dialog>
  );
}
