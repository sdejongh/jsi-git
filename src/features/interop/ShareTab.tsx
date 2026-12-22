import { Copy, ExternalLink, Radio, Square } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { InstawebServer } from "@/bindings/InstawebServer";
import {
  Banner,
  Button,
  Checkbox,
  confirmDestructive,
  Field,
  formatCommand,
  IconButton,
  Input,
  Select,
} from "@/components";
import { reportError, runOperation } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { openUrl } from "@/ipc/app";
import { startInstaweb, stopInstaweb, useComponents } from "@/ipc/interop";
import type { RepoId } from "@/ipc/types";
import { share, stopSharing, useSharing } from "./daemon";
import { portOf } from "./model";
import { Section } from "./Section";

export function ShareTab({ repoId }: { repoId: RepoId }) {
  return (
    <>
      <Daemon repoId={repoId} />
      <Web repoId={repoId} />
    </>
  );
}

function Missing({ command, name }: { command: string; name: string }) {
  const { t } = useTranslation("interop");
  return (
    <p className="text-pretty text-sm">
      <strong className="font-medium">{t("missing.title", { command })}</strong> {t(`missing.${name}`)}
    </p>
  );
}

function Daemon({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("interop");
  const isInstalled = useComponents(repoId).data?.daemon;
  const sharing = useSharing((state) => state[repoId]);
  const [typedPort, setPort] = useState("9418");
  const [isOpen, setOpen] = useState(false);
  const [allowPush, setAllowPush] = useState(false);
  const port = portOf(typedPort);
  const start = async () => {
    if (port === null) return;
    // Every address of this computer.
    const listen = isOpen ? "0.0.0.0" : undefined;
    const command = formatCommand(
      "daemon",
      `--listen=${listen ?? "127.0.0.1"}`,
      `--port=${port}`,
      `--${allowPush ? "enable" : "disable"}=receive-pack`,
    );
    if (isOpen || allowPush) {
      const isSure = await confirmDestructive({
        title: t("daemon.confirm"),
        description: t("daemon.confirmHelp"),
        lossesTitle: t("daemon.allowed"),
        losses: [
          ...(isOpen ? [{ key: "open", label: t("daemon.anyoneReads") }] : []),
          ...(allowPush
            ? [{ key: "push", label: t(isOpen ? "daemon.anyoneWrites" : "daemon.localWrites") }]
            : []),
        ],
        confirmLabel: t("daemon.start"),
        command,
      });
      if (!isSure) return;
    }
    void share(repoId, { port, ...(listen ? { listen } : {}), allowPush });
  };
  return (
    <Section title={t("daemon.title")} help={t("daemon.help")}>
      {isInstalled === false ? (
        <Missing command="git daemon" name="daemon" />
      ) : sharing ? (
        <div className="flex flex-col gap-3" role="status">
          {sharing.isOpen && (
            <Banner tone="warning" className="rounded-control" title={t("daemon.isOpen")}>
              {sharing.canPush ? t("daemon.anyoneWrites") : t("daemon.anyoneReads")}
            </Banner>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {sharing.url ? (
              <>
                <code className="select-text break-all rounded-control bg-sunken px-3 py-1.5">
                  git clone {sharing.url}
                </code>
                <IconButton
                  icon={Copy}
                  label={t("copy")}
                  onClick={() => void copyText(`git clone ${sharing.url}`)}
                />
              </>
            ) : (
              <span className="text-muted">{t("daemon.starting")}</span>
            )}
            <Button icon={Square} className="ml-auto" onClick={() => void stopSharing(repoId)}>
              {t("daemon.stop")}
            </Button>
          </div>
          {sharing.isOpen && <p className="text-pretty text-muted text-sm">{t("daemon.address")}</p>}
        </div>
      ) : (
        <form
          className="flex flex-col gap-4 compact:gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <Checkbox
            checked={isOpen}
            onCheckedChange={setOpen}
            label={t("daemon.open")}
            help={t("daemon.openHelp")}
          />
          <Checkbox
            checked={allowPush}
            onCheckedChange={setAllowPush}
            label={t("daemon.push")}
            help={t("daemon.pushHelp")}
          />
          <Field label={t("port")} error={port === null && t("wrongPort")}>
            <Input
              className="max-w-32"
              inputMode="numeric"
              value={typedPort}
              onChange={(event) => setPort(event.target.value)}
            />
          </Field>
          <Button
            type="submit"
            icon={Radio}
            disabled={port === null || isInstalled === undefined}
            className="self-start"
          >
            {t("daemon.start")}
          </Button>
        </form>
      )}
    </Section>
  );
}

const servers: InstawebServer[] = ["lighttpd", "apache2", "python", "webrick", "plackup"];

function Web({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("interop");
  const isInstalled = useComponents(repoId).data?.instaweb;
  const [server, setServer] = useState<InstawebServer>("lighttpd");
  const [typedPort, setPort] = useState("1234");
  const [url, setUrl] = useState<string | null>(null);
  const port = portOf(typedPort);
  const open = (address: string) => openUrl(address).catch((error: unknown) => reportError(error, repoId));
  return (
    <Section title={t("web.title")} help={t("web.help")}>
      {isInstalled === false ? (
        <Missing command="git instaweb" name="instaweb" />
      ) : (
        <form
          className="flex flex-col gap-4 compact:gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (port === null) return;
            const address = await runOperation({
              repoId,
              title: t("web.starting"),
              command: formatCommand("instaweb", "--local", "--start", `--httpd=${server}`, `--port=${port}`),
              run: () => startInstaweb(repoId, server, port),
              refresh: [],
            });
            if (!address) return;
            setUrl(address);
            await open(address);
          }}
        >
          <div className="flex flex-wrap gap-4">
            <Field label={t("web.server")} help={t("web.serverHelp")}>
              <Select
                className="w-52"
                value={server}
                onValueChange={(value) => setServer(value as InstawebServer)}
                options={servers.map((value) => ({ value, label: value }))}
              />
            </Field>
            <Field label={t("port")} error={port === null && t("wrongPort")}>
              <Input
                className="max-w-32"
                inputMode="numeric"
                value={typedPort}
                onChange={(event) => setPort(event.target.value)}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" icon={ExternalLink} disabled={port === null || !isInstalled}>
              {t("web.start")}
            </Button>
            {/* Always there: the server may run since another day. */}
            <Button
              icon={Square}
              disabled={!isInstalled}
              onClick={async () => {
                const isDone = await runOperation({
                  repoId,
                  title: t("web.stopping"),
                  command: "git instaweb --stop",
                  run: async () => {
                    await stopInstaweb(repoId);
                    return true;
                  },
                  success: t("web.stopped"),
                  refresh: [],
                });
                if (isDone) setUrl(null);
              }}
            >
              {t("web.stop")}
            </Button>
            {url && (
              <Button variant="ghost" onClick={() => void open(url)}>
                {url}
              </Button>
            )}
          </div>
        </form>
      )}
    </Section>
  );
}
