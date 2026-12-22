import { FileDown, FileUp } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Checkbox,
  confirmDestructive,
  DirectoryField,
  Field,
  formatCommand,
  isAbsolutePath,
  joinPath,
} from "@/components";
import { RefPicker, toRevision, useRefs } from "@/components/refs";
import { runOperation } from "@/extensions";
import type { GitError } from "@/ipc/errors";
import { fastExport, fastImport } from "@/ipc/interop";
import { useRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { Section } from "./Section";

/** The whole history in one text file, which other tools can read, change and write. */
export function TransferTab({ repoId }: { repoId: RepoId }) {
  return (
    <>
      <Export repoId={repoId} />
      <Import repoId={repoId} />
    </>
  );
}

function Export({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("interop");
  const name = useRepository(repoId)?.name ?? "repository";
  const refs = useRefs(repoId);
  const [path, setPath] = useState("");
  const [revision, setRevision] = useState("");
  const [stripSignatures, setStripSignatures] = useState(false);
  const file = path.trim();
  const revisions = revision.trim() ? [toRevision(refs, revision)] : [];
  const command = `${formatCommand(
    "fast-export",
    `--signed-tags=${stripSignatures ? "strip" : "abort"}`,
    ...(revisions.length > 0 ? revisions : ["--all"]),
  )} > ${file || "…"}`;

  const run = async (confirmed: boolean): Promise<void> => {
    let failure: GitError | undefined;
    await runOperation({
      repoId,
      title: t("export.title"),
      command,
      run: (opId) => fastExport(repoId, file, { revisions, stripSignatures }, confirmed, opId),
      success: t("export.done", { file }),
      refresh: [],
      onError: (error) => {
        if (error.kind === "confirmationRequired") failure = error;
        return failure !== undefined;
      },
    });
    if (!failure) return;
    const isSure = await confirmDestructive({
      title: t("export.exists"),
      description: t("export.existsHelp"),
      losses: [{ key: file, label: <code className="break-all">{file}</code> }],
      confirmLabel: t("export.replace"),
      command,
    });
    if (isSure) await run(true);
  };
  return (
    <Section title={t("export.title")} help={t("export.help")}>
      <form
        className="flex flex-col gap-4 compact:gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (isAbsolutePath(file)) void run(false);
        }}
      >
        <DirectoryField
          label={t("export.file")}
          help={t("path")}
          value={path}
          onChange={setPath}
          fromDirectory={(folder) => joinPath(folder, `${name}.fast-export`)}
        />
        <Field label={t("export.what")} help={t("export.whatHelp")} optional>
          <RefPicker repoId={repoId} value={revision} onChange={setRevision} />
        </Field>
        <Checkbox
          checked={stripSignatures}
          onCheckedChange={setStripSignatures}
          label={t("export.strip")}
          help={t("export.stripHelp")}
        />
        <Button
          type="submit"
          variant="primary"
          icon={FileDown}
          disabled={!isAbsolutePath(file)}
          className="self-start"
        >
          {t("export.submit")}
        </Button>
      </form>
    </Section>
  );
}

function Import({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("interop");
  const [path, setPath] = useState("");
  const [force, setForce] = useState(false);
  const file = path.trim();
  return (
    <Section title={t("import.title")} help={t("import.help")}>
      <form
        className="flex flex-col gap-4 compact:gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!isAbsolutePath(file)) return;
          void runOperation({
            repoId,
            title: t("import.title"),
            command: `${formatCommand("fast-import", ...(force ? ["--force"] : []))} < ${file}`,
            run: (opId) => fastImport(repoId, file, force, opId),
            success: t("import.done"),
            undoable: true,
            refresh: ["refs", "status"],
          });
        }}
      >
        <DirectoryField
          label={t("import.file")}
          help={t("path")}
          value={path}
          onChange={setPath}
          fromDirectory={(folder) => joinPath(folder, "")}
        />
        <Checkbox
          checked={force}
          onCheckedChange={setForce}
          label={t("import.force")}
          help={t("import.forceHelp")}
        />
        <Button type="submit" icon={FileUp} disabled={!isAbsolutePath(file)} className="self-start">
          {t("import.submit")}
        </Button>
      </form>
    </Section>
  );
}
