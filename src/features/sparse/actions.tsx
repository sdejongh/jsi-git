import i18n from "i18next";
import type { BackfillOptions } from "@/bindings/BackfillOptions";
import type { Deepen } from "@/bindings/Deepen";
import type { SparseOptions } from "@/bindings/SparseOptions";
import type { SparseState } from "@/bindings/SparseState";
import { confirmDestructive, formatCommand, lossesOf, toast } from "@/components";
import { guard, runOperation } from "@/extensions";
import {
  addSparse,
  backfill,
  deepen,
  disableSparse,
  getSparseState,
  previewSparse,
  reapplySparse,
  setSparse,
} from "@/ipc/sparse";
import type { RepoId, Scope } from "@/ipc/types";
import { explainVersion } from "@/sequencer/version";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`sparse:${key}`, values);
const refresh: Scope[] = ["status", "config", "refs"];
const done = async (work: Promise<unknown>) => {
  await work;
  return true;
};

export const setCommand = (entries: readonly string[], options: SparseOptions): string =>
  formatCommand(
    "sparse-checkout",
    "set",
    options.patterns ? "--no-cone" : "--cone",
    options.sparseIndex !== undefined && (options.sparseIndex ? "--sparse-index" : "--no-sparse-index"),
    ...entries,
  );

/**
 * With folders, git deletes the ignored files of those that leave, and nothing keeps a copy: asks first.
 * Undefined when the user gives up, else whether something was confirmed.
 */
async function askForIgnored(
  repoId: RepoId,
  entries: readonly string[],
  command: string,
): Promise<boolean | undefined> {
  const { ignored } = await previewSparse(repoId, [...entries], {});
  if (ignored.length === 0) return false;
  const confirmed = await confirmDestructive({
    title: text("ignored.title"),
    description: text("ignored.help"),
    losses: lossesOf({ ignored }),
    confirmLabel: text("ignored.confirm"),
    command,
  });
  return confirmed ? true : undefined;
}

/** Goes back to an earlier choice. The files that were taken away come from the last commits again. */
async function goBack(repoId: RepoId, { enabled, cone, sparseIndex, patterns }: SparseState): Promise<void> {
  if (enabled) await apply(repoId, patterns, { patterns: !cone, sparseIndex }, false);
  else await disable(repoId, false);
}

export const apply = (
  repoId: RepoId,
  entries: readonly string[],
  options: SparseOptions,
  offersUndo = true,
): Promise<void> =>
  guard(repoId, async () => {
    const command = setCommand(entries, options);
    const confirmed = options.patterns ? false : await askForIgnored(repoId, entries, command);
    if (confirmed === undefined) return;
    const before = await getSparseState(repoId);
    const applied = await runOperation({
      repoId,
      title: text("apply.running"),
      command,
      run: (opId) => done(setSparse(repoId, opId, [...entries], options, confirmed)),
      refresh,
    });
    if (!applied) return;
    toast({
      tone: "success",
      title: text("apply.done"),
      onUndo: offersUndo ? () => void goBack(repoId, before) : undefined,
    });
  });

/** Brings one more folder, whatever else is being chosen. */
export const add = (repoId: RepoId, path: string): Promise<void> =>
  guard(repoId, async () => {
    const before = await getSparseState(repoId);
    const command = formatCommand("sparse-checkout", "add", path);
    // Nothing leaves with one more folder, unless files came back on their own since.
    const confirmed = await askForIgnored(repoId, [...before.patterns, path], command);
    if (confirmed === undefined) return;
    const added = await runOperation({
      repoId,
      title: text("add.running"),
      command,
      run: (opId) => done(addSparse(repoId, opId, [path], confirmed)),
      refresh,
    });
    if (!added) return;
    toast({ tone: "success", title: text("add.done", { path }), onUndo: () => void goBack(repoId, before) });
  });

export const reapply = (repoId: RepoId, { cone, patterns }: SparseState): Promise<void> =>
  guard(repoId, async () => {
    const command = formatCommand("sparse-checkout", "reapply");
    const confirmed = cone ? await askForIgnored(repoId, patterns, command) : false;
    if (confirmed === undefined) return;
    await runOperation({
      repoId,
      title: text("reapply.running"),
      command,
      run: (opId) => done(reapplySparse(repoId, opId, null, confirmed)),
      success: text("reapply.done"),
      refresh,
    });
  });

export const disable = (repoId: RepoId, offersUndo = true): Promise<void> =>
  guard(repoId, async () => {
    const before = await getSparseState(repoId);
    const disabled = await runOperation({
      repoId,
      title: text("disable.running"),
      command: formatCommand("sparse-checkout", "disable"),
      run: (opId) => done(disableSparse(repoId, opId)),
      refresh,
    });
    if (!disabled) return;
    toast({
      tone: "success",
      title: text("disable.done"),
      onUndo: offersUndo ? () => void goBack(repoId, before) : undefined,
    });
  });

export const backfillCommand = ({ sparse, minBatchSize }: BackfillOptions): string =>
  formatCommand(
    "backfill",
    sparse && "--sparse",
    minBatchSize !== undefined && `--min-batch-size=${minBatchSize}`,
  );

export const downloadFiles = (repoId: RepoId, options: BackfillOptions) =>
  runOperation({
    repoId,
    title: text("backfill.running"),
    command: backfillCommand(options),
    run: (opId) => done(backfill(repoId, opId, options)),
    success: text("backfill.done"),
    onError: explainVersion,
    refresh,
  });

export function deepenCommand(amount: Deepen, remote: string | null): string {
  const option = {
    by: () => `--deepen=${"commits" in amount ? amount.commits : "…"}`,
    depth: () => `--depth=${"commits" in amount ? amount.commits : "…"}`,
    since: () => `--shallow-since=${"date" in amount ? amount.date : "…"}`,
    excluding: () => `--shallow-exclude=${"revision" in amount ? amount.revision : "…"}`,
    unshallow: () => "--unshallow",
  }[amount.type]();
  return formatCommand("fetch", option, remote);
}

export const downloadHistory = (repoId: RepoId, amount: Deepen, remote: string | null) =>
  runOperation({
    repoId,
    title: text("deepen.running"),
    command: deepenCommand(amount, remote),
    run: (opId) => done(deepen(repoId, opId, remote, amount)),
    success: text("deepen.done"),
    refresh,
  });
