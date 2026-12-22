import { useQuery } from "@tanstack/react-query";
import { ChevronRight, FolderOpen } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CloneOptions } from "@/bindings/CloneOptions";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  ErrorState,
  Explain,
  Field,
  formatCommand,
  Input,
  openDialog,
  Select,
  useDialogHandle,
} from "@/components";
import { type RunOptions, runOperation, Slot } from "@/extensions";
import { pickDirectory } from "@/ipc/app";
import type { GitError } from "@/ipc/errors";
import { appKey } from "@/ipc/queries";
import { addRepository, cloneRepository, createRepository, scanFolder, useRegistry } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useWorkspace } from "@/stores/workspace";

/** Opens the new repository in a tab. */
function show(repoId: RepoId | undefined): void {
  if (!repoId) return;
  useSettings.getState().set({ onboarded: true });
  useWorkspace.getState().openTab(repoId);
}

/** Runs the operation of a dialog. When it fails, `again` brings the dialog back with what was typed. */
async function runOrAskAgain<T>(options: RunOptions<T>, again: (error: GitError) => void) {
  let failure: GitError | undefined;
  const result = await runOperation({
    ...options,
    onError: (error) => {
      if (error.kind !== "cancelled") failure = error;
      return false;
    },
  });
  if (failure) again(failure);
  return result;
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

/** Where the new repositories go in the sidebar. Absent as long as there is no group. */
function GroupField({ value, onChange }: { value: string; onChange: (groupId: string) => void }) {
  const { t } = useTranslation("repositories");
  const { groups } = useRegistry().data;
  if (groups.length === 0) return null;
  return (
    <Field label={t("group")}>
      <Select
        className="max-w-60"
        value={value}
        onValueChange={onChange}
        options={[
          { value: noGroup, label: t("noGroup") },
          ...groups.map(({ id, name }) => ({ value: id, label: name })),
        ]}
      />
    </Field>
  );
}
// Radix does not accept an empty value.
const noGroup = "none";
const groupIdOf = (value: string) => (value === noGroup ? null : value);

/** The repositories of the subfolders, with a box for each. Those of the list are already checked. */
function ScanResults({
  query,
  excluded,
  onChange,
}: {
  query: ReturnType<typeof useScan>;
  excluded: readonly string[];
  onChange: (excluded: string[]) => void;
}) {
  const { t } = useTranslation("repositories");
  const { found, known, error, isFetching } = query;
  if (error) return <ErrorState error={error} />;
  if (isFetching) return <p className="ml-7 text-muted">{t("add.scanning")}</p>;
  if (found.length === 0) return <p className="ml-7 text-muted">{t("add.nothing")}</p>;
  return (
    <section className="rounded-control border border-line bg-sunken">
      <h3 className="px-3 pt-2 font-medium text-muted text-sm">{t("add.found", { count: found.length })}</h3>
      <ul className="flex max-h-56 flex-col gap-1.5 overflow-auto px-3 py-2">
        {found.map((path) => (
          <li key={path}>
            <Checkbox
              label={<span className="break-all font-mono text-sm">{path}</span>}
              help={known.has(path) ? t("add.known") : undefined}
              disabled={known.has(path)}
              checked={known.has(path) || !excluded.includes(path)}
              onCheckedChange={(checked) =>
                onChange(checked ? excluded.filter((item) => item !== path) : [...excluded, path])
              }
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Deep enough for "projects/client/repository", without reading a whole disk. */
const scanDepth = 4;

function useScan(path: string, enabled: boolean) {
  const query = useQuery({
    queryKey: appKey("scan", path),
    queryFn: () => scanFolder(path, scanDepth),
    enabled: enabled && path !== "",
    // The disk may have changed since the last time.
    staleTime: 0,
    gcTime: 0,
  });
  const { repositories } = useRegistry().data;
  return {
    found: query.data ?? [],
    known: new Set(repositories.map((repo) => repo.path)),
    error: query.error,
    isFetching: query.isFetching,
  };
}

export function AddDialog({ initialPath = "", initialScan = false }) {
  const { t } = useTranslation("repositories");
  const [path, setPath] = useState(initialPath);
  const [scan, setScan] = useState(initialScan);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [group, setGroup] = useState(noGroup);
  const folder = path.trim();
  const query = useScan(folder, scan);
  const chosen = query.found.filter((item) => !query.known.has(item) && !excluded.includes(item));
  const groupId = groupIdOf(group);
  const addOne = async () =>
    show(
      await runOrAskAgain(
        { repoId: null, title: t("add.running"), run: () => addRepository(folder, groupId) },
        // It may be the folder that contains the projects.
        ({ kind }) =>
          void openDialog(<AddDialog initialPath={folder} initialScan={kind === "notARepository"} />),
      ),
    );
  const addMany = async () => {
    await runOperation({
      repoId: null,
      title: t("add.running"),
      run: async () => {
        for (const item of chosen) await addRepository(item, groupId);
      },
      success: t("add.added", { count: chosen.length }),
    });
    useSettings.getState().set({ onboarded: true });
  };
  return (
    <FormDialog
      title={t("add.title")}
      description={t("add.description")}
      submitLabel={scan ? t("add.submitMany", { count: chosen.length }) : t("add.submit")}
      ready={scan ? chosen.length > 0 : folder !== ""}
      onSubmit={scan ? addMany : addOne}
    >
      <Field label={t("folder")} help={scan ? undefined : t("add.folderHelp")}>
        <FolderInput value={path} onChange={setPath} />
      </Field>
      <Checkbox checked={scan} onCheckedChange={setScan} label={t("add.scan")} help={t("add.scanHelp")} />
      {scan && folder !== "" && <ScanResults query={query} excluded={excluded} onChange={setExcluded} />}
      <GroupField value={group} onChange={setGroup} />
    </FormDialog>
  );
}

type HistoryChoice = "full" | "blobless" | "shallow";
const historyOptions: Record<HistoryChoice, CloneOptions> = {
  full: {},
  blobless: { filter: { type: "noBlobs" } },
  shallow: { depth: 1 },
};
const historyFlags: Record<HistoryChoice, string | null> = {
  full: null,
  blobless: "--filter=blob:none",
  shallow: "--depth=1",
};

const emptyClone = {
  url: "",
  folder: "",
  group: noGroup,
  branch: "",
  history: "full" as HistoryChoice,
  singleBranch: false,
  submodules: false,
};

export function CloneDialog({ initial = emptyClone }: { initial?: typeof emptyClone }) {
  const { t } = useTranslation("repositories");
  const [form, setForm] = useState(initial);
  const { url, folder, group, branch, history, singleBranch, submodules } = form;
  const change = (values: Partial<typeof form>) => setForm({ ...form, ...values });
  const name = nameFromUrl(url);
  const target = folder && name ? joinPath(folder, name) : "";
  const command = (address: string, path: string | null) =>
    formatCommand(
      "clone",
      branch.trim() && `--branch=${branch.trim()}`,
      historyFlags[history],
      singleBranch && "--single-branch",
      submodules && "--recurse-submodules",
      address,
      path,
    );
  const options: CloneOptions = {
    ...historyOptions[history],
    ...(branch.trim() ? { branch: branch.trim() } : {}),
    singleBranch,
    recurseSubmodules: submodules,
  };
  return (
    <FormDialog
      title={t("clone.title")}
      description={t("clone.description")}
      submitLabel={t("clone.submit")}
      ready={target !== ""}
      onSubmit={async () =>
        show(
          await runOrAskAgain(
            {
              repoId: null,
              title: t("clone.running", { name }),
              command: command(url.trim(), target),
              run: (opId) =>
                cloneRepository({ url: url.trim(), path: target, options, groupId: groupIdOf(group), opId }),
              success: t("clone.done", { name }),
            },
            () => void openDialog(<CloneDialog initial={form} />),
          ),
        )
      }
    >
      <Slot name="repository.clone" url={url} onChoose={(address) => change({ url: address })} />
      <Field label={t("clone.url")} help={t("clone.urlHelp")}>
        <Input
          mono
          autoFocus
          placeholder="https://example.org/team/project.git"
          value={url}
          onChange={(event) => change({ url: event.target.value })}
        />
      </Field>
      <Field
        label={t("clone.parent")}
        help={target ? t("clone.into", { path: target }) : t("clone.parentHelp")}
      >
        <FolderInput value={folder} onChange={(value) => change({ folder: value })} />
      </Field>
      <GroupField value={group} onChange={(value) => change({ group: value })} />
      <details className="group">
        <summary className="flex cursor-default items-center gap-1.5 font-medium text-muted hover:text-fg">
          <ChevronRight className="size-icon transition-transform group-open:rotate-90" aria-hidden />
          {t("options")}
        </summary>
        <div className="mt-4 flex flex-col gap-5 compact:mt-2 compact:gap-3">
          <Field label={t("clone.history")} help={t(`clone.${history}Help`)}>
            <Select<HistoryChoice>
              value={history}
              onValueChange={(value) => change({ history: value })}
              options={(["full", "blobless", "shallow"] as const).map((value) => ({
                value,
                label: t(`clone.${value}`),
              }))}
            />
          </Field>
          <Field label={t("clone.branch")} help={t("clone.branchHelp")}>
            <Input
              mono
              className="max-w-60"
              value={branch}
              onChange={(event) => change({ branch: event.target.value })}
            />
          </Field>
          <Checkbox
            checked={singleBranch}
            onCheckedChange={(value) => change({ singleBranch: value })}
            label={t("clone.singleBranch")}
          />
          <Checkbox
            checked={submodules}
            onCheckedChange={(value) => change({ submodules: value })}
            label={t("clone.submodules")}
            help={t("clone.submodulesHelp")}
          />
        </div>
      </details>
      <CommandPreview
        command={command(url.trim() || "https://example.org/team/project.git", target || null)}
      />
    </FormDialog>
  );
}

const emptyRepository = { folder: "", name: "", branch: "main", bare: false, group: noGroup };

export function CreateDialog({ initial = emptyRepository }: { initial?: typeof emptyRepository }) {
  const { t } = useTranslation("repositories");
  const [form, setForm] = useState(initial);
  const { folder, name, branch, bare, group } = form;
  const change = (values: Partial<typeof form>) => setForm({ ...form, ...values });
  const path = folder && name.trim() ? joinPath(folder, name.trim()) : "";
  return (
    <FormDialog
      title={t("create.title")}
      description={t("create.description")}
      submitLabel={t("create.submit")}
      ready={path !== "" && branch.trim() !== ""}
      onSubmit={async () => {
        show(
          await runOrAskAgain(
            {
              repoId: null,
              title: t("create.running", { name }),
              command: formatCommand("init", bare && "--bare", `--initial-branch=${branch}`, path),
              run: () =>
                createRepository({ path, initialBranch: branch.trim(), bare, groupId: groupIdOf(group) }),
              success: t("create.done", { name }),
            },
            () => void openDialog(<CreateDialog initial={form} />),
          ),
        );
      }}
    >
      <Field label={t("create.name")}>
        <Input autoFocus value={name} onChange={(event) => change({ name: event.target.value })} />
      </Field>
      <Field label={t("create.parent")} help={path ? t("clone.into", { path }) : t("clone.parentHelp")}>
        <FolderInput value={folder} onChange={(value) => change({ folder: value })} />
      </Field>
      <Field label={t("create.branch")}>
        <Input
          mono
          className="max-w-60"
          value={branch}
          onChange={(event) => change({ branch: event.target.value })}
        />
      </Field>
      <GroupField value={group} onChange={(value) => change({ group: value })} />
      <div>
        <Checkbox
          checked={bare}
          onCheckedChange={(value) => change({ bare: value })}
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
