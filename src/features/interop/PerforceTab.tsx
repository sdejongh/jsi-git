import { Download } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, DirectoryField, Field, formatCommand, Input, isAbsolutePath } from "@/components";
import { useRefs } from "@/components/refs";
import { cloneP4, runP4 } from "@/ipc/interop";
import type { RepoId } from "@/ipc/types";
import { bring } from "./actions";
import { Exchanges } from "./Exchanges";
import { Section, WhenInstalled } from "./Section";

export function PerforceTab({ repoId }: { repoId: RepoId }) {
  // Where `git p4` keeps what it received.
  const isLinked = useRefs(repoId).some(({ fullName }) => fullName.startsWith("refs/remotes/p4/"));
  return (
    <WhenInstalled repoId={repoId} name="p4">
      {isLinked && <Work repoId={repoId} />}
      <Clone />
    </WhenInstalled>
  );
}

function Work({ repoId }: { repoId: RepoId }) {
  return (
    <Exchanges
      system="Perforce"
      prefix="p4"
      steps={[
        {
          name: "rebase",
          repoId,
          command: "git p4 rebase",
          run: (opId) => runP4(repoId, { type: "rebase" }, false, opId),
          undoable: true,
        },
        {
          name: "send",
          repoId,
          command: "git p4 submit",
          run: (opId) => runP4(repoId, { type: "submit", dryRun: false }, true, opId),
          trial: {
            command: "git p4 submit --dry-run",
            run: (opId) => runP4(repoId, { type: "submit", dryRun: true }, false, opId),
          },
        },
        {
          name: "fetch",
          repoId,
          command: "git p4 sync",
          run: (opId) => runP4(repoId, { type: "sync" }, false, opId),
        },
      ]}
    />
  );
}

function Clone() {
  const { t } = useTranslation("interop");
  const [typed, setDepot] = useState("");
  const [path, setPath] = useState("");
  const depot = typed.trim();
  const folder = path.trim();
  const isReady = /^\/\/./.test(depot) && isAbsolutePath(folder);
  return (
    <Section title={t("p4.cloneTitle")} help={t("p4.cloneHelp")}>
      <form
        className="flex flex-col gap-4 compact:gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!isReady) return;
          const command = formatCommand("p4", "clone", `--destination=${folder}`, depot);
          void bring("Perforce", command, (opId) => cloneP4(depot, folder, opId));
        }}
      >
        <Field label={t("p4.depot")} help={t("p4.depotHelp")}>
          <Input
            mono
            value={typed}
            placeholder="//depot/project"
            onChange={(event) => setDepot(event.target.value)}
          />
        </Field>
        <DirectoryField label={t("newFolder")} help={t("path")} value={path} onChange={setPath} />
        <Button type="submit" icon={Download} disabled={!isReady} className="self-start">
          {t("bring")}
        </Button>
      </form>
    </Section>
  );
}
