import { Download } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, DirectoryField, Field, Input, isAbsolutePath } from "@/components";
import { importCvs } from "@/ipc/interop";
import type { RepoId } from "@/ipc/types";
import { bring } from "./actions";
import { Section, WhenInstalled } from "./Section";

export function CvsTab({ repoId }: { repoId: RepoId }) {
  return (
    <WhenInstalled repoId={repoId} name="cvsimport">
      <Import />
    </WhenInstalled>
  );
}

function Import() {
  const { t } = useTranslation("interop");
  const [typedRoot, setRoot] = useState("");
  const [typedModule, setModule] = useState("");
  const [path, setPath] = useState("");
  const [authors, setAuthors] = useState("");
  const root = typedRoot.trim();
  const module = typedModule.trim();
  const directory = path.trim();
  const authorsFile = authors.trim();
  const isReady =
    root !== "" &&
    module !== "" &&
    !module.startsWith("-") &&
    isAbsolutePath(directory) &&
    (authorsFile === "" || isAbsolutePath(authorsFile));
  return (
    <Section title={t("cvs.title")} help={t("cvs.help")}>
      <form
        className="flex flex-col gap-4 compact:gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!isReady) return;
          const options = { root, module, directory, ...(authorsFile ? { authorsFile } : {}) };
          // Without the address, which can hold a password.
          void bring("CVS", `git cvsimport -d … ${module}`, (opId) => importCvs(options, opId));
        }}
      >
        <Field label={t("cvs.root")} help={t("cvs.rootHelp")}>
          <Input
            mono
            value={typedRoot}
            placeholder=":pserver:anonymous@cvs.example.org:/cvs"
            onChange={(event) => setRoot(event.target.value)}
          />
        </Field>
        <Field label={t("cvs.module")}>
          <Input mono value={typedModule} onChange={(event) => setModule(event.target.value)} />
        </Field>
        <DirectoryField label={t("cvs.folder")} help={t("path")} value={path} onChange={setPath} />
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
