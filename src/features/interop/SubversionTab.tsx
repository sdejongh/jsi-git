import { Download } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, DirectoryField, Field, formatCommand, Input, isAbsolutePath } from "@/components";
import { useConfigEntries } from "@/ipc/config";
import { cloneSvn, runSvn } from "@/ipc/interop";
import type { RepoId } from "@/ipc/types";
import { bring } from "./actions";
import { Exchanges } from "./Exchanges";
import { withoutLogin } from "./model";
import { Section, WhenInstalled } from "./Section";

export function SubversionTab({ repoId }: { repoId: RepoId }) {
  // `git svn` writes the address there when it clones.
  const isLinked = useConfigEntries(repoId).data?.some(({ key }) => /^svn-remote\..*\.url$/i.test(key));
  return (
    <WhenInstalled repoId={repoId} name="svn">
      {isLinked && <Work repoId={repoId} />}
      <Clone />
    </WhenInstalled>
  );
}

function Work({ repoId }: { repoId: RepoId }) {
  return (
    <Exchanges
      system="Subversion"
      prefix="svn"
      steps={[
        {
          name: "rebase",
          repoId,
          command: "git svn rebase",
          run: (opId) => runSvn(repoId, { type: "rebase" }, false, opId),
          undoable: true,
        },
        {
          name: "send",
          repoId,
          command: "git svn dcommit",
          run: (opId) => runSvn(repoId, { type: "dcommit", dryRun: false }, true, opId),
          trial: {
            command: "git svn dcommit --dry-run",
            run: (opId) => runSvn(repoId, { type: "dcommit", dryRun: true }, false, opId),
          },
        },
        {
          name: "fetch",
          repoId,
          command: "git svn fetch",
          run: (opId) => runSvn(repoId, { type: "fetch" }, false, opId),
        },
        {
          name: "info",
          repoId,
          command: "git svn info",
          run: (opId) => runSvn(repoId, { type: "info" }, false, opId),
        },
      ]}
    />
  );
}

function Clone() {
  const { t } = useTranslation("interop");
  const [url, setUrl] = useState("");
  const [path, setPath] = useState("");
  const [authors, setAuthors] = useState("");
  const [isStandard, setStandard] = useState(true);
  const address = url.trim();
  const folder = path.trim();
  const authorsFile = authors.trim() || null;
  const isReady =
    address !== "" && isAbsolutePath(folder) && (authorsFile === null || isAbsolutePath(authorsFile));
  return (
    <Section title={t("svn.cloneTitle")} help={t("svn.cloneHelp")}>
      <form
        className="flex flex-col gap-4 compact:gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!isReady) return;
          const command = formatCommand(
            "svn",
            "clone",
            ...(isStandard ? ["--stdlayout"] : []),
            ...(authorsFile ? [`--authors-file=${authorsFile}`] : []),
            withoutLogin(address),
            folder,
          );
          void bring("Subversion", command, (opId) =>
            cloneSvn(address, folder, isStandard, authorsFile, opId),
          );
        }}
      >
        <Field label={t("svn.url")}>
          <Input
            mono
            value={url}
            placeholder="https://svn.example.org/project"
            onChange={(event) => setUrl(event.target.value)}
          />
        </Field>
        <DirectoryField label={t("newFolder")} help={t("path")} value={path} onChange={setPath} />
        <Checkbox
          checked={isStandard}
          onCheckedChange={setStandard}
          label={t("svn.standard")}
          help={t("svn.standardHelp")}
        />
        <Field label={t("authors")} help={t("authorsHelp")} optional>
          <Input mono value={authors} onChange={(event) => setAuthors(event.target.value)} />
        </Field>
        <Button type="submit" icon={Download} disabled={!isReady} className="self-start">
          {t("bring")}
        </Button>
      </form>
    </Section>
  );
}
