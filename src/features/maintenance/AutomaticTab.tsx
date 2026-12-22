import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/app/settings/SettingsSection";
import type { MaintenanceScheduler } from "@/bindings/MaintenanceScheduler";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  confirmDestructive,
  Dialog,
  Disclosure,
  Field,
  formatCommand,
  openDialog,
  Select,
  Switch,
  useDialogHandle,
} from "@/components";
import {
  reconfigureScalar,
  registerRepository,
  registerScalar,
  setFsmonitor,
  setUntrackedCache,
  startSchedule,
  stopSchedule,
  unregisterRepository,
  unregisterScalar,
  useRegistered,
  useScalarRepositories,
  useStatusAcceleration,
} from "@/ipc/maint";
import { useRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { act } from "./actions";

const isOn = (value: string | null) => /^(true|yes|on|1)$/i.test(value ?? "");
const isOff = (value: string | null) => value === null || /^(false|no|off|0|)$/i.test(value);
const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, "") === b.replace(/[\\/]+$/, "");

/** What git does by itself, and what makes it faster on large projects. */
export function AutomaticTab({ repoId }: { repoId: RepoId }) {
  return (
    <div className="mx-auto w-full max-w-[820px] p-pad">
      <Schedule repoId={repoId} />
      <Speed repoId={repoId} />
      <Scalar repoId={repoId} />
    </div>
  );
}

function Repositories({ paths, own }: { paths: readonly string[]; own: string }) {
  const { t } = useTranslation("maintenance");
  if (paths.length === 0) return <p className="text-muted">{t("schedule.none")}</p>;
  return (
    <ul className="flex flex-col gap-1">
      {paths.map((path) => (
        <li key={path} className="flex items-center gap-2">
          <code className="min-w-0 select-text break-all text-sm">{path}</code>
          {samePath(path, own) && <Badge tone="accent">{t("schedule.this")}</Badge>}
        </li>
      ))}
    </ul>
  );
}

function Schedule({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const path = useRepository(repoId)?.path ?? "";
  const { data } = useRegistered(repoId);
  const isRegistered = data?.some((item) => samePath(item, path)) ?? false;
  const stop = async () => {
    const command = formatCommand("maintenance", "stop");
    const isSure = await confirmDestructive({
      title: t("schedule.stopTitle"),
      description: t("schedule.stopHelp"),
      lossesTitle: t("schedule.stopList"),
      losses: (data ?? []).map((item) => ({ key: item, label: <code>{item}</code> })),
      confirmLabel: t("schedule.stop"),
      command,
    });
    if (isSure) {
      await act(repoId, t("schedule.changing"), command, () => stopSchedule(repoId), t("schedule.stopped"));
    }
  };
  return (
    <SettingsSection title={t("schedule.title")} description={t("schedule.help")}>
      <div className="flex flex-col gap-3">
        {data && <Repositories paths={data} own={path} />}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void openDialog(<StartDialog repoId={repoId} />)}>
            {t("schedule.start")}
          </Button>
          <Button onClick={() => void stop()}>{t("schedule.stop")}</Button>
          <Button
            variant="ghost"
            onClick={() =>
              void act(
                repoId,
                t("schedule.changing"),
                formatCommand("maintenance", isRegistered ? "unregister" : "register"),
                () => (isRegistered ? unregisterRepository(repoId) : registerRepository(repoId)),
                t(isRegistered ? "schedule.unregistered" : "schedule.registered"),
              )
            }
          >
            {t(isRegistered ? "schedule.unregister" : "schedule.register")}
          </Button>
        </div>
        <p className="text-pretty text-muted text-sm">{t("schedule.registerHelp")}</p>
      </div>
    </SettingsSection>
  );
}

const schedulers: MaintenanceScheduler[] = ["auto", "systemdTimer", "crontab", "schtasks", "launchctl"];
const schedulerNames: Record<MaintenanceScheduler, string> = {
  auto: "auto",
  systemdTimer: "systemd-timer",
  crontab: "crontab",
  schtasks: "schtasks",
  launchctl: "launchctl",
};

/** Says what is installed on the computer before doing it. */
function StartDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const { open, close } = useDialogHandle();
  const [scheduler, setScheduler] = useState<MaintenanceScheduler>("auto");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("schedule.startTitle")}
      description={t("schedule.startHelp")}
      onSubmit={() => {
        close();
        void act(
          repoId,
          t("schedule.changing"),
          formatCommand("maintenance", "start", `--scheduler=${schedulerNames[scheduler]}`),
          () => startSchedule(repoId, scheduler),
          t("schedule.started"),
        );
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("schedule.turnOn")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <ul className="list-disc space-y-1 pl-5 text-pretty">
          <li>{t("schedule.does.hourly")}</li>
          <li>{t("schedule.does.system")}</li>
          <li>{t("schedule.does.config")}</li>
        </ul>
        <Disclosure title={t("options")}>
          <Field label={t("schedule.scheduler")} help={t("schedule.schedulerHelp")}>
            <Select
              value={scheduler}
              onValueChange={(value) => setScheduler(value as MaintenanceScheduler)}
              options={schedulers.map((value) => ({
                value,
                label: value === "auto" ? t("schedule.auto") : schedulerNames[value],
              }))}
            />
          </Field>
        </Disclosure>
      </div>
    </Dialog>
  );
}

function Speed({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const { data } = useStatusAcceleration(repoId);
  if (!data) return null;
  const { fsmonitor, fsmonitorSupported, fsmonitorRunning, untrackedCache } = data;
  // Something else than yes or no is a program of the user, which this switch would replace.
  const program = !isOn(fsmonitor) && !isOff(fsmonitor) ? fsmonitor : null;
  return (
    <SettingsSection title={t("speed.title")} description={t("speed.help")}>
      <div className="flex flex-col gap-4 compact:gap-2.5">
        <Field
          inline
          label={
            <>
              {t("speed.fsmonitor")} {fsmonitorRunning && <Badge tone="added">{t("speed.running")}</Badge>}
            </>
          }
          help={
            program
              ? t("speed.program", { program })
              : t(fsmonitorSupported ? "speed.fsmonitorHelp" : "speed.unsupported")
          }
        >
          <Switch
            ariaLabel={t("speed.fsmonitor")}
            checked={isOn(fsmonitor)}
            disabled={(!fsmonitorSupported && !isOn(fsmonitor)) || program !== null}
            onCheckedChange={(enabled) =>
              void act(
                repoId,
                t("speed.changing"),
                formatCommand("config", "core.fsmonitor", String(enabled)),
                () => setFsmonitor(repoId, enabled),
                t(enabled ? "speed.fsmonitorOn" : "speed.fsmonitorOff"),
              )
            }
          />
        </Field>
        <Field inline label={t("speed.untracked")} help={t("speed.untrackedHelp")}>
          <Switch
            ariaLabel={t("speed.untracked")}
            checked={isOn(untrackedCache)}
            onCheckedChange={(enabled) =>
              void act(
                repoId,
                t("speed.changing"),
                formatCommand("config", "core.untrackedCache", String(enabled)),
                () => setUntrackedCache(repoId, enabled),
                t(enabled ? "speed.untrackedOn" : "speed.untrackedOff"),
              )
            }
          />
        </Field>
      </div>
    </SettingsSection>
  );
}

function Scalar({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const path = useRepository(repoId)?.path ?? "";
  const { data } = useScalarRepositories(repoId);
  const isRegistered = data?.some((item) => samePath(item, path)) ?? false;
  return (
    <SettingsSection title={t("scalar.title")} description={t("scalar.help")}>
      <div className="flex flex-col gap-3">
        {data && data.length > 0 && <Repositories paths={data} own={path} />}
        <div className="flex flex-wrap gap-2">
          {isRegistered ? (
            <>
              <Button
                onClick={() =>
                  void act(
                    repoId,
                    t("scalar.changing"),
                    "scalar reconfigure",
                    () => reconfigureScalar(repoId),
                    t("scalar.reconfigured"),
                  )
                }
              >
                {t("scalar.reconfigure")}
              </Button>
              <Button
                onClick={() =>
                  void act(
                    repoId,
                    t("scalar.changing"),
                    "scalar unregister",
                    () => unregisterScalar(repoId),
                    t("scalar.unregistered"),
                  )
                }
              >
                {t("scalar.unregister")}
              </Button>
            </>
          ) : (
            <Button onClick={() => void openDialog(<ScalarDialog repoId={repoId} />)}>
              {t("scalar.register")}
            </Button>
          )}
        </div>
      </div>
    </SettingsSection>
  );
}

function ScalarDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const { open, close } = useDialogHandle();
  const [maintenance, setMaintenance] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("scalar.register")}
      description={t("scalar.help")}
      onSubmit={() => {
        close();
        void act(
          repoId,
          t("scalar.changing"),
          `scalar register${maintenance ? "" : " --no-maintenance"}`,
          (opId) => registerScalar(repoId, maintenance, opId),
          t("scalar.registered"),
        );
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("scalar.apply")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Banner tone="info" className="rounded-control" title={t("scalar.changes")}>
          {t("scalar.changesHelp")}
        </Banner>
        <Checkbox
          checked={maintenance}
          onCheckedChange={setMaintenance}
          label={t("scalar.maintenance")}
          help={t("scalar.maintenanceHelp")}
        />
      </div>
    </Dialog>
  );
}
