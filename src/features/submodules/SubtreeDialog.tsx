import { useState } from "react";
import { useTranslation } from "react-i18next";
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
import { nameProblem, RefPicker, suggestName, toRevision, useRefs } from "@/components/refs";
import type { RepoId } from "@/ipc/types";
import { openSubtree, runSubtree, subtreeCommand } from "./subtreeActions";

export type SubtreeAction = "add" | "pull" | "merge" | "push" | "split";

export interface SubtreeForm {
  prefix: string;
  repository: string;
  /** Branch or tag of the other repository. */
  reference: string;
  /** To merge: a commit that is already here. */
  commit: string;
  /** To split: where to put the result. */
  branch: string;
  squash: boolean;
  message: string;
}

const empty: SubtreeForm = {
  prefix: "",
  repository: "",
  reference: "main",
  commit: "",
  branch: "",
  squash: true,
  message: "",
};

export function SubtreeDialog({
  repoId,
  action,
  initial,
}: {
  repoId: RepoId;
  action: SubtreeAction;
  initial?: Partial<SubtreeForm>;
}) {
  const { t } = useTranslation("submodules");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const [typed, setForm] = useState<SubtreeForm>({ ...empty, ...initial });
  const change = (values: Partial<SubtreeForm>) => setForm({ ...typed, ...values });
  const form: SubtreeForm = {
    ...typed,
    prefix: (typed.prefix || (action === "add" ? nameFromUrl(typed.repository) : ""))
      .trim()
      .replace(/^[/\\]+|[/\\]+$/g, ""),
    repository: typed.repository.trim(),
    reference: typed.reference.trim(),
    message: typed.message.trim(),
  };
  const isRemote = action === "add" || action === "pull" || action === "push";
  const makesCommit = action === "add" || action === "pull" || action === "merge";
  const taken = refs.filter((ref) => ref.kind === "local").map((ref) => ref.name);
  const problem = action === "split" && form.branch !== "" ? nameProblem(form.branch, taken) : null;
  const ready =
    form.prefix !== "" &&
    (!isRemote || (form.repository !== "" && form.reference !== "")) &&
    (action !== "merge" || form.commit.trim() !== "") &&
    problem === null;
  const submit = async () => {
    if (!ready) return;
    close();
    const final = action === "merge" ? { ...form, commit: toRevision(refs, form.commit) } : form;
    if (!(await runSubtree(repoId, action, final))) void openSubtree(repoId, action, typed);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t(`subtree.${action}.title`, { prefix: form.prefix })}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t(`subtree.${action}.submit`)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t(`subtree.${action}.explain`)}</Explain>
        {isRemote && (
          <>
            <Field label={t("url")} help={action === "add" ? undefined : t("subtree.urlHelp")} required>
              <PathInput
                kind="folder"
                title={t("add.choose")}
                value={typed.repository}
                placeholder="https://example.org/team/library.git"
                onChange={(repository) => change({ repository })}
              />
            </Field>
            <Field
              label={t(action === "push" ? "subtree.push.branch" : "subtree.reference")}
              help={action === "push" ? t("subtree.push.branchHelp") : undefined}
              required
            >
              <Input
                mono
                value={typed.reference}
                onChange={({ target }) => change({ reference: target.value })}
              />
            </Field>
          </>
        )}
        {action === "add" && (
          <Field label={t("add.path")} help={t("add.pathHelp")} required>
            <Input
              mono
              value={typed.prefix || form.prefix}
              onChange={({ target }) => change({ prefix: target.value })}
            />
          </Field>
        )}
        {action === "merge" && (
          <Field label={t("subtree.merge.commit")} help={t("subtree.merge.commitHelp")} required>
            <RefPicker repoId={repoId} value={typed.commit} onChange={(commit) => change({ commit })} />
          </Field>
        )}
        {action === "split" && (
          <Field
            label={t("subtree.split.branch")}
            help={t("subtree.split.branchHelp")}
            error={problem ? t(`branches:create.problem.${problem}`, { name: form.branch }) : undefined}
            optional
          >
            <Input
              mono
              value={typed.branch}
              onChange={({ target }) => change({ branch: suggestName(target.value) })}
            />
          </Field>
        )}
        {makesCommit && (
          <Checkbox
            checked={typed.squash}
            onCheckedChange={(squash) => change({ squash })}
            label={t("subtree.squash")}
            help={t(action === "add" ? "subtree.squashHelp" : "subtree.squashSame")}
          />
        )}
        {makesCommit && (
          <Disclosure defaultOpen={false}>
            <Field label={t("subtree.message")} optional>
              <Input value={typed.message} onChange={({ target }) => change({ message: target.value })} />
            </Field>
          </Disclosure>
        )}
        <CommandPreview command={subtreeCommand(action, form)} />
      </div>
    </Dialog>
  );
}
