import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Issue } from "@/bindings/forge/Issue";
import { Button, CommandPreview, Dialog, Field, formatCommand, Input, useDialogHandle } from "@/components";
import type { Hosted } from "@/components/forge";
import { nameProblem, RefPicker, suggestName, toRevision, useRefs } from "@/components/refs";
import { switchTo } from "@/extensions";
import { branchNameOf } from "./model";

/** Starts the work on an issue: a branch whose name tells which one. */
export function IssueBranchDialog({ hosted, issue }: { hosted: Hosted; issue: Issue }) {
  const { t } = useTranslation("issues");
  const { open, close } = useDialogHandle();
  const { repoId, remote } = hosted;
  const refs = useRefs(repoId);
  const branches = refs.flatMap((ref) => ref.branch ?? []);
  // Work starts from what everyone has, not from the branch that happens to be checked out.
  const main = branches.find((branch) => branch.remote === remote && branch.isDefault);
  const current = branches.find((branch) => branch.current);
  const [typedStart, setStart] = useState<string>();
  const start = typedStart ?? main?.name ?? current?.name ?? "HEAD";
  const [name, setName] = useState(() => branchNameOf(issue.number, issue.title));
  const problem =
    name === ""
      ? null
      : nameProblem(
          name,
          branches.filter((branch) => branch.remote === null).map((branch) => branch.name),
        );
  const ready = name !== "" && problem === null && start.trim() !== "";
  const submit = async () => {
    if (!ready) return;
    close();
    await switchTo(repoId, { type: "newBranch", name, start: toRevision(refs, start), track: false }, name);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("branch.title", { number: issue.number })}
      description={issue.title}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("branch.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field
          label={t("branch.name")}
          required
          error={problem ? t(problem === "taken" ? "branch.taken" : "branch.invalid") : undefined}
        >
          <Input mono value={name} onChange={(event) => setName(suggestName(event.target.value))} />
        </Field>
        <Field label={t("branch.start")} help={t("branch.startHelp")}>
          <RefPicker repoId={repoId} value={start} onChange={setStart} />
        </Field>
        <CommandPreview command={formatCommand("switch", "--create", name || "…", start)} />
      </div>
    </Dialog>
  );
}
