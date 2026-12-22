import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AddWorktreeOptions } from "@/bindings/AddWorktreeOptions";
import type { WorktreeCheckout } from "@/bindings/WorktreeCheckout";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Disclosure,
  Explain,
  Field,
  Input,
  isAbsolutePath,
  joinPath,
  PathInput,
  RadioList,
  splitPath,
  useDialogHandle,
} from "@/components";
import { findRef, nameProblem, RefPicker, suggestName, toRevision, useRefs } from "@/components/refs";
import type { RepoId } from "@/ipc/types";
import { useWorktrees } from "@/ipc/worktree";
import { add, addCommand, openAdd } from "./actions";
import { nameOf, proposePath } from "./model";

export interface AddForm {
  what: "branch" | "new" | "detached" | "orphan";
  /** The branch, or the starting point of a new one, by its short or full name. */
  start: string;
  name: string;
  /** Null follows what is checked out. */
  path: string | null;
  opens: boolean;
  options: AddWorktreeOptions;
}

const empty: AddForm = { what: "branch", start: "", name: "", path: null, opens: true, options: {} };

/** Checks out a branch or a commit in a folder of its own. */
export function AddWorktreeDialog({ repoId, initial }: { repoId: RepoId; initial?: Partial<AddForm> }) {
  const { t } = useTranslation("worktrees");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const worktrees = useWorktrees(repoId).data ?? [];
  const [form, setForm] = useState<AddForm>({ ...empty, ...initial });
  const change = (values: Partial<AddForm>) => setForm({ ...form, ...values });
  const { what, name, options, opens } = form;
  const setOptions = (values: AddWorktreeOptions) => change({ options: { ...options, ...values } });

  const ref = findRef(refs, form.start);
  const start = ref?.name ?? form.start;
  const branch = ref?.kind === "local" ? ref.branch : undefined;
  const makesBranch = what === "new" || what === "orphan";
  const taken = refs.filter((item) => item.kind === "local").map((item) => item.name);
  const problem = makesBranch && name !== "" ? nameProblem(name, taken) : null;
  const elsewhere = what === "branch" ? (branch?.worktree ?? null) : null;

  const main = worktrees.find((worktree) => worktree.isMain)?.path ?? "";
  const label = makesBranch ? name : what === "detached" && !ref ? start.slice(0, 8) : start;
  const path = (form.path ?? (main && label ? proposePath(main, label) : "")).trim();
  const isUsed = worktrees.some((worktree) => worktree.path === path);

  const revision = start.trim() === "" ? undefined : toRevision(refs, start);
  const checkout: WorktreeCheckout =
    what === "branch"
      ? { type: "branch", name: branch?.shortName ?? "" }
      : what === "new"
        ? { type: "newBranch", name, ...(revision && { start: revision }) }
        : what === "orphan"
          ? { type: "orphan", name }
          : { type: "detached", ...(revision && { revision }) };
  const ready =
    isAbsolutePath(path) &&
    !isUsed &&
    (what === "detached" ||
      (what === "branch" ? branch !== undefined && (!elsewhere || options.force) : name !== "" && !problem));

  const submit = async () => {
    if (!ready) return;
    close();
    if (!(await add(repoId, path, checkout, options, opens))) void openAdd(repoId, form);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("add.title")}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t(opens ? "add.submitOpen" : "add.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("add.explain")}</Explain>
        <Field label={t("add.what")}>
          <RadioList
            label={t("add.what")}
            value={what}
            onValueChange={(value) => change({ what: value })}
            options={[
              { value: "branch", label: t("add.branch"), help: t("add.branchHelp") },
              { value: "new", label: t("add.new"), help: t("add.newHelp") },
              { value: "detached", label: t("add.detached"), help: t("add.detachedHelp") },
              { value: "orphan", label: t("add.orphan"), help: t("add.orphanHelp") },
            ]}
          />
        </Field>
        {makesBranch && (
          <Field
            label={t("add.name")}
            required
            error={problem ? t(`branches:create.problem.${problem}`, { name }) : undefined}
          >
            <Input mono value={name} onChange={({ target }) => change({ name: suggestName(target.value) })} />
          </Field>
        )}
        {what !== "orphan" && (
          <Field
            label={t(what === "branch" ? "add.which" : "add.start")}
            required={what === "branch"}
            help={what === "branch" ? undefined : t("add.startHelp")}
            error={
              what !== "branch" || start === ""
                ? undefined
                : !branch
                  ? t(ref?.kind === "remote" ? "add.isRemote" : "add.notBranch")
                  : elsewhere && !options.force
                    ? t("add.elsewhere", { path: elsewhere })
                    : undefined
            }
          >
            <RefPicker repoId={repoId} value={start} onChange={(value) => change({ start: value })} />
          </Field>
        )}
        <Field
          label={t("add.path")}
          required
          help={t("add.pathHelp")}
          error={isUsed ? t("add.used") : undefined}
        >
          <PathInput
            kind="folder"
            title={t("add.choose")}
            value={path}
            onChange={(value) => change({ path: value })}
            within={(folder) => joinPath(folder, splitPath(path).name || nameOf({ path: main }))}
          />
        </Field>
        <Checkbox
          checked={opens}
          onCheckedChange={(value) => change({ opens: value })}
          label={t("add.opens")}
        />
        <Disclosure defaultOpen={false}>
          <Checkbox
            checked={options.lock ?? false}
            onCheckedChange={(lock) => setOptions({ lock })}
            label={t("add.lock")}
            help={t("lock.help")}
          />
          {options.lock && (
            <Field label={t("lock.reason")} optional>
              <Input
                value={options.lockReason ?? ""}
                placeholder={t("lock.placeholder")}
                onChange={({ target }) => setOptions({ lockReason: target.value || undefined })}
              />
            </Field>
          )}
          <Checkbox
            checked={options.noCheckout ?? false}
            onCheckedChange={(noCheckout) => setOptions({ noCheckout })}
            label={t("add.noCheckout")}
            help={t("add.noCheckoutHelp")}
          />
          {what === "branch" && (
            <Checkbox
              checked={options.force ?? false}
              onCheckedChange={(force) => setOptions({ force })}
              label={t("add.force")}
              help={t("add.forceHelp")}
            />
          )}
        </Disclosure>
        <CommandPreview command={addCommand(path, checkout, options)} />
      </div>
    </Dialog>
  );
}
