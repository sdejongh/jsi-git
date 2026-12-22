import i18n from "i18next";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import type { NewRepository } from "@/bindings/forge/NewRepository";
import { confirmDestructive, formatCommand, openDialog, toast } from "@/components";
import {
  AccountDialog,
  addressOf,
  browse,
  choicesOf,
  type Hosted,
  hostOf,
  type Protocol,
} from "@/components/forge";
import { runOperation } from "@/extensions";
import { accepted, pushCommand } from "@/extensions/push";
import {
  accountsChanged,
  createHostedRepository,
  forkRepository,
  getRepository,
  listAccounts,
  listHostedRemotes,
  setUseForGit,
} from "@/ipc/forge";
import { addRemote, pushRefs } from "@/ipc/remote";
import type { RepoId, Repository } from "@/ipc/types";
import { ForkDialog } from "./ForkDialog";
import { PublishDialog } from "./PublishDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`forge:${key}`, values);

export const openAccount = () => openDialog<string>(<AccountDialog />);

/** The user agreed in the dialog. */
export async function allowGit(account: ForgeAccountInfo): Promise<void> {
  await setUseForGit(account.id, true);
  await accountsChanged();
}

export interface Publication {
  account: ForgeAccountInfo;
  created: NewRepository;
  remote: string;
  protocol: Protocol;
  useToken: boolean;
}

/** Others can copy what is public before it is made private again. */
async function confirmPublic(name: string, account: ForgeAccountInfo): Promise<boolean> {
  return confirmDestructive({
    title: text("publish.public.title", { name }),
    description: text("publish.public.help"),
    losses: [
      { key: "history", label: text("publish.public.history") },
      { key: "names", label: text("publish.public.names") },
    ],
    lossesTitle: text("publish.public.list", { host: hostOf(account.webUrl) }),
    confirmLabel: text("publish.public.confirm"),
  });
}

/** Creates the repository on the platform and adds it as a remote. Gives the name of the remote. */
export async function createAndAdd(
  repoId: RepoId,
  { account, created, remote, protocol, useToken }: Publication,
): Promise<string | undefined> {
  const { name } = created;
  if (created.visibility === "public" && !(await confirmPublic(name, account))) return undefined;
  return runOperation({
    repoId,
    title: text("publish.creating", { name, host: hostOf(account.webUrl) }),
    refresh: ["config", "refs"],
    run: async () => {
      if (useToken) await allowGit(account);
      const repository = await createHostedRepository(account.id, created, created.visibility === "public");
      await addRemote(repoId, remote, addressOf(repository, protocol));
      return remote;
    },
  });
}

/** Puts a repository that is only here on a platform: creates it there, then pushes the current branch. */
export async function publish(repo: Repository): Promise<void> {
  const remote = await openDialog<string>(<PublishDialog repo={repo} />);
  const { branch } = repo;
  if (!remote) return;
  if (branch === null || repo.headSha === null) {
    toast({ tone: "success", title: text("publish.created"), description: text("publish.nothingToPush") });
    return;
  }
  const ref = `refs/heads/${branch}`;
  const refs = [{ source: ref, destination: ref }];
  const options = { setUpstream: true };
  await runOperation({
    repoId: repo.id,
    title: i18n.t("shell:sync.pushing", { name: branch }),
    command: pushCommand(remote, refs, options),
    run: async (opId) => accepted(await pushRefs(repo.id, opId, remote, refs, options)),
    success: text("publish.done", { name: branch }),
  });
}

/** The repository of the platform, outside React. Says so when there is none. */
export async function findHosted(repoId: RepoId): Promise<Hosted | undefined> {
  const [remotes, accounts] = await Promise.all([listHostedRemotes(repoId), listAccounts()]);
  const [hosted] = choicesOf(repoId, remotes, accounts);
  if (!hosted) toast({ title: text("notHosted.title"), description: text("notHosted.help") });
  return hosted;
}

export async function openFork(repoId: RepoId): Promise<void> {
  const hosted = await findHosted(repoId);
  if (hosted) void openDialog(<ForkDialog hosted={hosted} />);
}

export async function openRepositoryPage(repoId: RepoId): Promise<void> {
  const hosted = await findHosted(repoId);
  if (hosted) await browse((await getRepository(hosted)).webUrl);
}

export async function fork(
  hosted: Hosted,
  owner: string | null,
  name: string,
  remote: string,
  protocol: Protocol,
): Promise<void> {
  const { repoId } = hosted;
  await runOperation({
    repoId,
    title: text("fork.running", { name }),
    command: formatCommand("remote", "add", remote, "…"),
    refresh: ["config", "refs"],
    run: async () => {
      const copy = await forkRepository(hosted, { owner, name: name === hosted.repo.name ? null : name });
      await addRemote(repoId, remote, addressOf(copy, protocol));
      return copy;
    },
    success: (copy) => text("fork.done", { name: copy.fullName, remote }),
  });
}
