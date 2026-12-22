import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GcOptions } from "@/bindings/GcOptions";
import type { MaintenanceTask } from "@/bindings/MaintenanceTask";
import type { MultiPackIndexAction } from "@/bindings/MultiPackIndexAction";
import type { RepackOptions } from "@/bindings/RepackOptions";
import { Button, Checkbox, confirmDestructive, Field, formatCommand, Select, toast } from "@/components";
import { runOperation } from "@/extensions";
import {
  multiPackIndex,
  packRefs,
  prune,
  repack,
  runGc,
  runMaintenance,
  verifyCommitGraph,
  writeCommitGraph,
} from "@/ipc/maint";
import type { RepoId } from "@/ipc/types";
import { act, confirmDeletion } from "./actions";
import { ageKey, ages, gcCommand } from "./model";

/** Each tool of git on its own, for those who know them. */
export function StepsTab({ repoId }: { repoId: RepoId }) {
  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-3 p-pad compact:gap-2">
      <Gc repoId={repoId} />
      <Repack repoId={repoId} />
      <Prune repoId={repoId} />
      <PackRefs repoId={repoId} />
      <CommitGraph repoId={repoId} />
      <MultiPackIndex repoId={repoId} />
      <Tasks repoId={repoId} />
    </div>
  );
}

function Step({ name, children, actions }: { name: string; children?: ReactNode; actions: ReactNode }) {
  const { t } = useTranslation("maintenance");
  return (
    <section className="rounded-panel border border-line bg-surface p-4 compact:p-2.5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-72">
          <h3 className="font-semibold">
            {t(`step.${name}.title`)} <code className="font-normal text-sm text-subtle">git {name}</code>
          </h3>
          <p className="text-pretty text-muted text-sm">{t(`step.${name}.help`)}</p>
        </div>
        <div className="flex flex-wrap gap-2">{actions}</div>
      </div>
      {children && <div className="mt-3 flex flex-col gap-2">{children}</div>}
    </section>
  );
}

function Flags<K extends string>({
  names,
  values,
  step,
  onChange,
}: {
  names: readonly K[];
  values: Partial<Record<K, boolean>>;
  step: string;
  onChange: (name: K, checked: boolean) => void;
}) {
  const { t } = useTranslation("maintenance");
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-2">
      {names.map((name) => (
        <Checkbox
          key={name}
          checked={values[name] ?? false}
          onCheckedChange={(checked) => onChange(name, checked)}
          label={t(`step.${step}.${name as string}`)}
        />
      ))}
    </div>
  );
}

const never = "never";

function Gc({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const [options, setOptions] = useState<GcOptions>({ prune: never, keepReflogs: true });
  const { keepReflogs, prune: age = never } = options;
  const run = async () => {
    const command = gcCommand({ ...options, prune: age });
    const isSafe = age === never && keepReflogs === true;
    if (!isSafe && !(await confirmDeletion(t("step.gc.confirm"), t("step.gc.run"), command))) return;
    await act(
      repoId,
      t("step.gc.running"),
      command,
      (opId) => runGc(repoId, options, !isSafe, opId),
      t("step.gc.done"),
    );
  };
  return (
    <Step
      name="gc"
      actions={
        <Button size="sm" onClick={() => void run()}>
          {t("step.gc.run")}
        </Button>
      }
    >
      <Flags
        step="gc"
        names={["keepReflogs", "aggressive", "keepLargestPack", "auto"] as const}
        values={options}
        onChange={(name, checked) => setOptions({ ...options, [name]: checked })}
      />
      <Field inline label={t("step.gc.prune")}>
        <Select
          className="w-64"
          value={age}
          onValueChange={(value) => setOptions({ ...options, prune: value })}
          options={[never, ...ages].map((value) => ({ value, label: t(`age.${ageKey(value)}`) }))}
        />
      </Field>
    </Step>
  );
}

function Repack({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const [options, setOptions] = useState<RepackOptions>({
    all: true,
    deleteRedundant: true,
    keepUnreachable: true,
  });
  const { all, deleteRedundant, keepUnreachable, recompute, writeBitmap } = options;
  const run = async () => {
    const command = formatCommand(
      "repack",
      ...(all ? [keepUnreachable ? "-A" : "-a"] : []),
      ...(deleteRedundant ? ["-d"] : []),
      ...(recompute ? ["-f"] : []),
      ...(writeBitmap ? ["--write-bitmap-index"] : []),
    );
    const deletes = all === true && deleteRedundant === true && !keepUnreachable;
    if (deletes && !(await confirmDeletion(t("step.repack.confirm"), t("step.repack.run"), command))) return;
    await act(
      repoId,
      t("step.repack.running"),
      command,
      // The choice was explained by the option itself when nothing is lost.
      (opId) => repack(repoId, options, true, opId),
      t("step.repack.done"),
    );
  };
  return (
    <Step
      name="repack"
      actions={
        <Button size="sm" onClick={() => void run()}>
          {t("step.repack.run")}
        </Button>
      }
    >
      <Flags
        step="repack"
        names={["all", "deleteRedundant", "keepUnreachable", "recompute", "writeBitmap"] as const}
        values={options}
        onChange={(name, checked) => setOptions({ ...options, [name]: checked })}
      />
    </Step>
  );
}

function Prune({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const [age, setAge] = useState<string>("2.weeks.ago");
  const command = (isDry: boolean) =>
    formatCommand("prune", "--verbose", ...(isDry ? ["--dry-run"] : []), `--expire=${age}`);
  const find = () =>
    runOperation({
      repoId,
      title: t("step.prune.counting"),
      command: command(true),
      run: (opId) => prune(repoId, age, true, false, opId),
      refresh: [],
    });
  const run = async () => {
    const found = await find();
    if (!found) return;
    if (found.length === 0) return void toast({ tone: "info", title: t("step.prune.nothing") });
    const isSure = await confirmDestructive({
      title: t("step.prune.confirm", { count: found.length }),
      description: t("unused.risk"),
      losses: found.slice(0, 200).map((oid) => ({ key: oid, label: <code>{oid}</code> })),
      confirmLabel: t("step.prune.run"),
      command: command(false),
      acknowledge: t("unused.acknowledge"),
    });
    if (!isSure) return;
    await runOperation({
      repoId,
      title: t("step.prune.running"),
      command: command(false),
      run: (opId) => prune(repoId, age, false, true, opId),
      success: (deleted) => t("step.prune.done", { count: deleted.length }),
      refresh: ["refs"],
    });
  };
  return (
    <Step
      name="prune"
      actions={
        <>
          <Button
            size="sm"
            onClick={async () => {
              const found = await find();
              if (found) toast({ tone: "info", title: t("step.prune.found", { count: found.length }) });
            }}
          >
            {t("step.prune.count")}
          </Button>
          <Button size="sm" variant="danger-ghost" onClick={() => void run()}>
            {t("step.prune.run")}
          </Button>
        </>
      }
    >
      <Field inline label={t("unused.age")}>
        <Select
          className="w-64"
          value={age}
          onValueChange={setAge}
          options={ages.map((value) => ({ value, label: t(`age.${ageKey(value)}`) }))}
        />
      </Field>
    </Step>
  );
}

function PackRefs({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  return (
    <Step
      name="pack-refs"
      actions={
        <Button
          size="sm"
          onClick={() =>
            void act(
              repoId,
              t("step.pack-refs.running"),
              formatCommand("pack-refs", "--all", "--prune"),
              () => packRefs(repoId),
              t("step.pack-refs.done"),
            )
          }
        >
          {t("step.pack-refs.run")}
        </Button>
      }
    />
  );
}

function CommitGraph({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const [changedPaths, setChangedPaths] = useState(true);
  return (
    <Step
      name="commit-graph"
      actions={
        <>
          <Button
            size="sm"
            onClick={() =>
              void act(
                repoId,
                t("step.verifying"),
                formatCommand("commit-graph", "verify"),
                (opId) => verifyCommitGraph(repoId, opId),
                t("step.commit-graph.verified"),
              )
            }
          >
            {t("step.verify")}
          </Button>
          <Button
            size="sm"
            onClick={() =>
              void act(
                repoId,
                t("step.commit-graph.running"),
                formatCommand(
                  "commit-graph",
                  "write",
                  "--reachable",
                  ...(changedPaths ? ["--changed-paths"] : []),
                ),
                (opId) => writeCommitGraph(repoId, changedPaths, opId),
                t("step.commit-graph.done"),
              )
            }
          >
            {t("step.write")}
          </Button>
        </>
      }
    >
      <Checkbox
        checked={changedPaths}
        onCheckedChange={setChangedPaths}
        label={t("step.commit-graph.changedPaths")}
      />
    </Step>
  );
}

function MultiPackIndex({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const actions: MultiPackIndexAction[] = ["verify", "expire", "repack", "write"];
  return (
    <Step
      name="multi-pack-index"
      actions={actions.map((action) => (
        <Button
          key={action}
          size="sm"
          title={t(`step.multi-pack-index.${action}Help`)}
          onClick={() =>
            void act(
              repoId,
              t("step.multi-pack-index.running"),
              formatCommand("multi-pack-index", action),
              (opId) => multiPackIndex(repoId, action, opId),
              t(`step.multi-pack-index.${action}Done`),
            )
          }
        >
          {t(`step.multi-pack-index.${action}`)}
        </Button>
      ))}
    />
  );
}

const tasks: Record<MaintenanceTask, string> = {
  prefetch: "prefetch",
  commitGraph: "commit-graph",
  looseObjects: "loose-objects",
  incrementalRepack: "incremental-repack",
  packRefs: "pack-refs",
  gc: "gc",
};
const taskNames = Object.keys(tasks) as MaintenanceTask[];

function Tasks({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const [chosen, setChosen] = useState<Partial<Record<MaintenanceTask, boolean>>>({
    prefetch: true,
    commitGraph: true,
    looseObjects: true,
    incrementalRepack: true,
  });
  const [auto, setAuto] = useState(false);
  const list = taskNames.filter((name) => chosen[name]);
  const run = async () => {
    const command = formatCommand(
      "maintenance",
      "run",
      ...(auto ? ["--auto"] : []),
      ...list.map((name) => `--task=${tasks[name]}`),
    );
    // Without a task, git runs the configured ones, which can delete too.
    const deletes = list.length === 0 || list.includes("gc");
    if (
      deletes &&
      !(await confirmDeletion(t("step.maintenance.confirm"), t("step.maintenance.run"), command))
    ) {
      return;
    }
    await act(
      repoId,
      t("step.maintenance.running"),
      command,
      (opId) => runMaintenance(repoId, list, auto, deletes, opId),
      t("step.maintenance.done"),
    );
  };
  return (
    <Step
      name="maintenance"
      actions={
        <Button size="sm" onClick={() => void run()}>
          {t("step.maintenance.run")}
        </Button>
      }
    >
      <Flags
        step="maintenance"
        names={taskNames}
        values={chosen}
        onChange={(name, checked) => setChosen({ ...chosen, [name]: checked })}
      />
      {list.length === 0 && <p className="text-modified text-sm">{t("step.maintenance.configured")}</p>}
      <Checkbox checked={auto} onCheckedChange={setAuto} label={t("step.maintenance.auto")} />
    </Step>
  );
}
