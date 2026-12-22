import i18n from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { BisectState } from "@/bindings/BisectState";
import type { BisectVerdict } from "@/bindings/BisectVerdict";
import {
  Button,
  CommandPreview,
  confirmDestructive,
  Dialog,
  Field,
  formatCommand,
  Input,
  openDialog,
  toast,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions/actions";
import { getBisectState, markBisect, replayBisect, resetBisect } from "@/ipc/bisect";
import { createBranch as createBranchAt } from "@/ipc/branch";
import { revertCommits } from "@/ipc/pick";
import { queryClient, repoKey } from "@/ipc/queries";
import type { RepoId } from "@/ipc/types";
import { runOnHistory } from "@/sequencer/run";
import { answersOf, defaultTerms, verdictWord } from "./model";
import { useBisectStore } from "./store";

const refresh = ["status", "refs", "operation"] as ("status" | "refs" | "operation")[];

export async function mark(repoId: RepoId, verdict: BisectVerdict, revisions: string[] = []) {
  const { marking, setMarking } = useBisectStore.getState();
  if (marking[repoId]) return;
  setMarking(repoId, true);
  try {
    // The words may have been chosen at the start: the command shows them.
    const terms = (await getBisectState(repoId).catch(() => null))?.terms ?? defaultTerms;
    await runOperation({
      repoId,
      title: i18n.t("bisect:marking"),
      command: formatCommand("bisect", verdictWord(verdict, terms), ...revisions),
      refresh,
      run: (opId) => markBisect(repoId, verdict, revisions, opId),
    });
    // The buttons come back once they are about the next commit.
    await queryClient.refetchQueries({ queryKey: repoKey(repoId, "operation", "bisect"), exact: true });
  } finally {
    setMarking(repoId, false);
  }
}

/** Ends the search and says what became of the changes it had set aside. */
async function reset(repoId: RepoId): Promise<boolean> {
  let done = false;
  await runOperation({
    repoId,
    title: i18n.t("bisect:stopping"),
    command: formatCommand("bisect", "reset"),
    refresh,
    run: async (opId) => {
      const { restored, keptInStash } = await resetBisect(repoId, opId);
      done = true;
      if (keptInStash)
        toast({ title: i18n.t("bisect:aside.kept"), tone: "info", duration: Number.POSITIVE_INFINITY });
      else if (restored) toast({ title: i18n.t("bisect:aside.restored"), tone: "success" });
    },
  });
  return done;
}

/** The answers given so far are only in the search: losing them is asked about first. */
async function confirmForgetting(
  state: BisectState | null,
  title: string,
  confirmLabel: string,
  command: string,
) {
  if (!state || state.outcome || answersOf(state).length === 0) return true;
  return confirmDestructive({
    title,
    description: i18n.t("bisect:forget.description"),
    losses: answersOf(state).map(({ oid, verdict }) => ({
      key: `${verdict}${oid}`,
      label: oid.slice(0, 8),
      detail: i18n.t(`bisect:verdictName.${verdict}`, {
        term: verdict === "skip" ? "" : state.terms[verdict],
      }),
    })),
    confirmLabel,
    command,
  });
}

export async function stopSearch(repoId: RepoId, state: BisectState | null) {
  const known = state ?? (await getBisectState(repoId).catch(() => null));
  const command = formatCommand("bisect", "reset");
  if (!(await confirmForgetting(known, i18n.t("bisect:stop.title"), i18n.t("bisect:stop.confirm"), command)))
    return;
  await reset(repoId);
}

export async function replay(repoId: RepoId, state: BisectState | null, log: string) {
  const command = "git bisect replay <log>";
  const title = i18n.t("bisect:replay.title");
  if (!(await confirmForgetting(state, title, i18n.t("bisect:replay.confirm"), command))) return undefined;
  return runOperation({
    repoId,
    title: i18n.t("bisect:replay.running"),
    command,
    refresh,
    run: (opId) => replayBisect(repoId, log, opId),
  });
}

/** Ends the search, to get the branch back, then reverts what was found. */
export async function revertFound(repoId: RepoId, oid: string, subject: string) {
  const command = formatCommand("revert", "--no-edit", oid.slice(0, 12));
  const confirmed = await confirmDestructive({
    title: i18n.t("bisect:revert.title", { subject }),
    description: i18n.t("bisect:revert.description"),
    losses: [],
    confirmLabel: i18n.t("bisect:revert.confirm"),
    command: `${formatCommand("bisect", "reset")}\n${command}`,
  });
  if (!confirmed) return;
  if (!(await reset(repoId))) return;
  await runOnHistory({
    repoId,
    title: i18n.t("bisect:revert.running"),
    command,
    run: (opId) => revertCommits(repoId, { type: "commits", revisions: [oid] }, {}, opId),
    done: i18n.t("bisect:revert.done"),
    readyToCommit: i18n.t("bisect:revert.done"),
    upToDate: i18n.t("bisect:revert.nothing"),
  });
}

export const createBranch = (repoId: RepoId, oid: string) =>
  openDialog(<BranchDialog repoId={repoId} oid={oid} />);

function BranchDialog({ repoId, oid }: { repoId: RepoId; oid: string }) {
  const { t } = useTranslation("bisect");
  const { open, close } = useDialogHandle();
  const [name, setName] = useState("");
  const command = formatCommand("branch", name || "<name>", oid.slice(0, 12));
  const create = () => {
    if (!name) return;
    close();
    void runOperation({
      repoId,
      title: t("branch.running", { name }),
      command,
      refresh,
      success: t("branch.done", { name }),
      run: () => createBranchAt(repoId, name, { start: oid }),
    });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("branch.title")}
      description={t("branch.description", { hash: oid.slice(0, 8) })}
      onSubmit={create}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!name}>
            {t("branch.confirm")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={t("branch.name")}>
          <Input autoFocus mono value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <CommandPreview command={command} />
      </div>
    </Dialog>
  );
}
