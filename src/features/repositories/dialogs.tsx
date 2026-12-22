import { FolderOpen } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Explain,
  Field,
  formatCommand,
  Input,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions";
import { pickDirectory } from "@/ipc/app";
import { appKey, queryClient } from "@/ipc/queries";
import { addRepository, cloneRepository, createRepository } from "@/ipc/repo";
import type { RepoSummary } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useWorkspace } from "@/stores/workspace";

/** Refreshes the sidebar and opens the new repository in a tab. */
async function show(repo: RepoSummary | undefined): Promise<void> {
  if (!repo) return;
  await queryClient.invalidateQueries({ queryKey: appKey("registry") });
  useSettings.getState().set({ onboarded: true });
  useWorkspace.getState().openTab(repo.id);
}

/** "https://host/team/project.git" and "git@host:team/project.git" both give "project". */
export function nameFromUrl(url: string): string {
  const last =
    url
      .trim()
      .replace(/[/\\]+$/, "")
      .split(/[/\\:]/)
      .at(-1) ?? "";
  return last.replace(/\.git$/, "");
}

/** Keeps the separator already used in the path, so that Windows paths stay Windows paths. */
export function joinPath(folder: string, name: string): string {
  const separator = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  return `${folder.replace(/[/\\]+$/, "")}${separator}${name}`;
}

function FolderInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation("repositories");
  return (
    <div className="flex gap-2">
      <Input mono value={value} onChange={(event) => onChange(event.target.value)} />
      <Button
        icon={FolderOpen}
        onClick={async () => {
          const folder = await pickDirectory(t("chooseFolder"));
          if (folder !== null) onChange(folder);
        }}
      >
        {t("browse")}
      </Button>
    </div>
  );
}

interface FormDialogProps {
  title: string;
  description: string;
  submitLabel: string;
  ready: boolean;
  onSubmit: () => void;
  children: ReactNode;
}

function FormDialog({ title, description, submitLabel, ready, onSubmit, children }: FormDialogProps) {
  const { t } = useTranslation("components");
  const { open, close } = useDialogHandle();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={title}
      description={description}
      onSubmit={() => {
        if (!ready) return;
        close();
        onSubmit();
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 compact:gap-3">{children}</div>
    </Dialog>
  );
}

export function AddDialog() {
  const { t } = useTranslation("repositories");
  const [path, setPath] = useState("");
  return (
    <FormDialog
      title={t("add.title")}
      description={t("add.description")}
      submitLabel={t("add.submit")}
      ready={path.trim() !== ""}
      onSubmit={async () => {
        await show(
          await runOperation({
            repoId: null,
            title: t("add.running"),
            run: () => addRepository(path.trim()),
          }),
        );
      }}
    >
      <Field label={t("folder")} help={t("add.folderHelp")}>
        <FolderInput value={path} onChange={setPath} />
      </Field>
    </FormDialog>
  );
}

export function CloneDialog() {
  const { t } = useTranslation("repositories");
  const [url, setUrl] = useState("");
  const [folder, setFolder] = useState("");
  const name = nameFromUrl(url);
  const target = folder && name ? joinPath(folder, name) : "";
  return (
    <FormDialog
      title={t("clone.title")}
      description={t("clone.description")}
      submitLabel={t("clone.submit")}
      ready={target !== ""}
      onSubmit={async () => {
        await show(
          await runOperation({
            repoId: null,
            title: t("clone.running", { name }),
            command: formatCommand("clone", url.trim(), target),
            run: (opId) => cloneRepository({ url: url.trim(), path: target, opId }),
            success: t("clone.done", { name }),
          }),
        );
      }}
    >
      <Field label={t("clone.url")} help={t("clone.urlHelp")}>
        <Input
          mono
          autoFocus
          placeholder="https://example.org/team/project.git"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </Field>
      <Field
        label={t("clone.parent")}
        help={target ? t("clone.into", { path: target }) : t("clone.parentHelp")}
      >
        <FolderInput value={folder} onChange={setFolder} />
      </Field>
      <CommandPreview
        command={formatCommand("clone", url.trim() || "https://example.org/team/project.git", target || null)}
      />
    </FormDialog>
  );
}

export function CreateDialog() {
  const { t } = useTranslation("repositories");
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("main");
  const [bare, setBare] = useState(false);
  const path = folder && name.trim() ? joinPath(folder, name.trim()) : "";
  return (
    <FormDialog
      title={t("create.title")}
      description={t("create.description")}
      submitLabel={t("create.submit")}
      ready={path !== "" && branch.trim() !== ""}
      onSubmit={async () => {
        await show(
          await runOperation({
            repoId: null,
            title: t("create.running", { name }),
            command: formatCommand("init", bare && "--bare", `--initial-branch=${branch}`, path),
            run: () => createRepository({ path, initialBranch: branch.trim(), bare }),
            success: t("create.done", { name }),
          }),
        );
      }}
    >
      <Field label={t("create.name")}>
        <Input autoFocus value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field label={t("create.parent")} help={path ? t("clone.into", { path }) : t("clone.parentHelp")}>
        <FolderInput value={folder} onChange={setFolder} />
      </Field>
      <Field label={t("create.branch")}>
        <Input mono className="max-w-60" value={branch} onChange={(event) => setBranch(event.target.value)} />
      </Field>
      <div>
        <Checkbox
          checked={bare}
          onCheckedChange={setBare}
          label={t("create.bare")}
          help={t("create.bareHelp")}
        />
        <Explain className="mt-1 ml-7">{t("create.bareExplain")}</Explain>
      </div>
      <CommandPreview
        command={formatCommand(
          "init",
          bare && "--bare",
          `--initial-branch=${branch}`,
          path || name || t("folder"),
        )}
      />
    </FormDialog>
  );
}
