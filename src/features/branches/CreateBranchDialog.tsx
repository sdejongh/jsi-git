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
  formatCommand,
  Input,
  RadioList,
  useDialogHandle,
} from "@/components";
import { findRef, RefPicker, toRevision, useRefs } from "@/components/refs";
import { runOperation, switchTo } from "@/extensions";
import { createBranch } from "@/ipc/branch";
import type { RepoId } from "@/ipc/types";
import { moveBranch } from "./actions";
import { nameProblem, suggestName } from "./model";

/** Creates a branch from any commit, branch or tag, and goes to it unless told otherwise. */
export function CreateBranchDialog({ repoId, start: initial }: { repoId: RepoId; start?: string }) {
  const { t } = useTranslation("branches");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const branches = refs.flatMap((ref) => ref.branch ?? []);
  const current = branches.find((branch) => branch.current)?.name ?? "HEAD";
  // The starting point may be given by its full name.
  const [typedStart, setStart] = useState(initial);
  const start = (typedStart && findRef(refs, typedStart)?.name) ?? typedStart ?? current;
  const startRef = findRef(refs, start);
  const remote = startRef?.kind === "remote" ? startRef.branch : undefined;
  const [typedName, setName] = useState<string | null>(null);
  // A local branch usually has the name of the remote one it follows.
  const name = typedName ?? remote?.shortName ?? "";
  const [track, setTrack] = useState(true);
  const [switches, setSwitches] = useState(true);
  const [history, setHistory] = useState<"start" | "orphan">("start");
  const isOrphan = history === "orphan";

  const taken = branches.filter((branch) => branch.remote === null);
  const problem =
    name === ""
      ? null
      : nameProblem(
          name,
          taken.map((branch) => branch.name),
        );
  const existing = problem === "taken" ? taken.find((branch) => branch.name === name) : undefined;
  const canMove = existing !== undefined && existing.worktree === null && !existing.current && !isOrphan;
  const ready = name !== "" && (problem === null || canMove) && start.trim() !== "";
  const revision = toRevision(refs, start);
  const follows = remote !== undefined && track;

  const submit = async () => {
    if (!ready) return;
    close();
    if (existing) {
      if ((await moveBranch(repoId, name, revision)) && switches) {
        await switchTo(repoId, { type: "branch", name }, name);
      }
      return;
    }
    if (isOrphan) return void (await switchTo(repoId, { type: "orphan", name, keepFiles: true }, name));
    const tracking = remote ? { track } : {};
    if (switches) {
      await switchTo(repoId, { type: "newBranch", name, start: revision, ...tracking }, name);
      return;
    }
    await runOperation({
      repoId,
      title: t("create.running", { name }),
      command: formatCommand("branch", follows && "--track", name, start),
      run: () => createBranch(repoId, name, { start: revision, ...tracking }),
      success: t("create.done", { name }),
    });
  };

  const command = isOrphan
    ? formatCommand("switch", "--orphan", name || "…")
    : existing
      ? formatCommand("branch", "--force", name, start)
      : switches
        ? formatCommand("switch", follows && "--track", "--create", name || "…", start)
        : formatCommand("branch", follows && "--track", name || "…", start);
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("create.title")}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {existing
              ? t("create.move", { name })
              : switches || isOrphan
                ? t("create.submitSwitch")
                : t("create.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("create.explain")}</Explain>
        <Field
          label={t("create.name")}
          required
          help={canMove ? t("create.moveHelp", { name, start }) : t("create.nameHelp")}
          error={problem && !canMove ? t(`create.problem.${problem}`, { name }) : undefined}
        >
          <Input
            mono
            value={name}
            onChange={(event) => setName(suggestName(event.target.value))}
            placeholder={t("create.placeholder")}
          />
        </Field>
        {!isOrphan && (
          <Field label={t("create.start")} help={t("create.startHelp")}>
            <RefPicker repoId={repoId} value={start} onChange={setStart} />
          </Field>
        )}
        {remote && !isOrphan && !existing && (
          <Checkbox
            checked={track}
            onCheckedChange={setTrack}
            label={t("create.track", { name: remote.name })}
            help={t("create.trackHelp")}
          />
        )}
        {!isOrphan && (
          <Checkbox checked={switches} onCheckedChange={setSwitches} label={t("create.switch")} />
        )}
        <Disclosure defaultOpen={false}>
          <RadioList
            label={t("create.history")}
            value={history}
            onValueChange={setHistory}
            options={[
              { value: "start", label: t("create.fromStart"), help: t("create.fromStartHelp") },
              { value: "orphan", label: t("create.orphan"), help: t("create.orphanHelp") },
            ]}
          />
        </Disclosure>
        <CommandPreview command={command} />
      </div>
    </Dialog>
  );
}
