import i18n from "i18next";
import type { CreateTagOptions } from "@/bindings/CreateTagOptions";
import type { PushOptions } from "@/bindings/PushOptions";
import type { PushRef } from "@/bindings/PushRef";
import { chooseAction, confirmDestructive, formatCommand, openDialog, retireUndo, toast } from "@/components";
import { runOperation } from "@/extensions";
import { guard } from "@/extensions/actions";
import { accepted, pushCommand } from "@/extensions/push";
import { undoOperations } from "@/extensions/undo";
import { getRemoteRefs, listRemotes, pushRefs } from "@/ipc/remote";
import { createTag, deleteTag } from "@/ipc/tag";
import type { RepoId, Tag } from "@/ipc/types";
import { CreateTagDialog } from "./CreateTagDialog";
import { PushTagsDialog } from "./PushTagsDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`tags:${key}`, values);

export const openCreate = (repoId: RepoId, target?: string) =>
  openDialog(<CreateTagDialog repoId={repoId} target={target} />);
/** The same dialog: git moves a tag by making it again. */
export const openMove = (repoId: RepoId, tag: Tag) =>
  openDialog(<CreateTagDialog repoId={repoId} move={tag} />);

/** Without tags, offers all those that the server does not have. */
export async function openPush(repoId: RepoId, tags?: readonly Tag[]): Promise<void> {
  await guard(repoId, async () => {
    const remotes = (await listRemotes(repoId)).map((remote) => remote.name);
    if (remotes.length === 0) {
      toast({ title: text("noRemote"), description: text("noRemoteHelp") });
      return;
    }
    void openDialog(<PushTagsDialog repoId={repoId} remotes={remotes} tags={tags} />);
  });
}

export function createCommand(name: string, target: string, { kind, force }: CreateTagOptions): string {
  const message = kind && kind.type !== "lightweight" ? kind.message.trim().split("\n")[0] : undefined;
  return formatCommand(
    "tag",
    force && "--force",
    kind?.type === "annotated" && "--annotate",
    kind?.type === "signed" && (kind.key ? `--local-user=${kind.key}` : "--sign"),
    message && `--message=${message}`,
    name,
    target,
  );
}

export async function create(
  repoId: RepoId,
  name: string,
  target: string,
  options: CreateTagOptions,
): Promise<void> {
  const done = await runOperation({
    repoId,
    title: text("create.running", { name }),
    command: createCommand(name, target, options),
    run: async (opId) => {
      await createTag(repoId, opId, name, options);
      return true;
    },
  });
  if (!done) return;
  toast({
    tone: "success",
    title: text(options.force ? "create.moved" : "create.done", { name, target }),
    description: options.force ? text("create.movedHelp") : undefined,
    // Only a tag that was replaced has a restore point. Undoing a new one is deleting it.
    onUndo: options.force
      ? () => void undoOperations(repoId, 1)
      : () =>
          void runOperation({
            repoId,
            title: text("delete.running", { count: 1, name }),
            run: () => deleteTag(repoId, name),
          }),
  });
}

/** Undo brings them back, so there is no question. */
export async function deleteTags(repoId: RepoId, tags: readonly Tag[]): Promise<void> {
  const [first] = tags;
  if (!first) return;
  // That of "Tag created" would delete it again.
  retireUndo();
  let count = 0;
  await runOperation({
    repoId,
    title: text("delete.running", { count: tags.length, name: first.name }),
    command: formatCommand("tag", "--delete", ...tags.map((tag) => tag.name)),
    run: async () => {
      for (const { name } of tags) {
        await deleteTag(repoId, name);
        count++;
      }
    },
  });
  if (count === 0) return;
  toast({
    tone: "success",
    title: text("delete.done", { count, name: first.name }),
    onUndo: () => void undoOperations(repoId, count),
  });
}

/** Asks which one when there are several. */
async function chooseRemote(repoId: RepoId): Promise<string | undefined> {
  const remotes = await listRemotes(repoId);
  if (remotes.length === 0) {
    toast({ title: text("noRemote"), description: text("noRemoteHelp") });
    return undefined;
  }
  if (remotes.length === 1) return remotes[0]?.name;
  return chooseAction({
    title: text("chooseRemote"),
    description: text("chooseRemoteHelp"),
    choices: remotes.map(({ name, urls }) => ({ value: name, label: name, help: urls[0] ?? "" })),
  });
}

/** Resolves with whether the server no longer has them. Always asks: Undo does not reach the server. */
export async function deleteOnRemote(repoId: RepoId, tags: readonly Tag[]): Promise<boolean> {
  let done = false;
  await guard(repoId, async () => {
    const remote = await chooseRemote(repoId);
    if (!remote) return;
    const server = await runOperation({
      repoId,
      title: text("push.asking", { name: remote }),
      command: formatCommand("ls-remote", "--tags", remote),
      run: (opId) => getRemoteRefs(repoId, opId, { type: "name", name: remote }),
    });
    if (!server) return;
    const present = server.refs.filter((ref) => tags.some((tag) => tag.fullName === ref.name));
    if (present.length === 0) {
      toast({ title: text("deleteRemote.absent", { count: tags.length, remote }) });
      done = true;
      return;
    }
    // Refused if the tag moves between the question and the answer.
    const refs = present.map(
      ({ name, oid }): PushRef => ({
        source: null,
        destination: name,
        force: { type: "withLease", expected: oid },
      }),
    );
    const short = (name: string) => name.replace("refs/tags/", "");
    const values = { count: present.length, name: short(present[0]?.name ?? ""), remote };
    const command = pushCommand(remote, refs);
    const confirmed = await confirmDestructive({
      title: text("deleteRemote.title", values),
      description: text("deleteRemote.help", { remote }),
      losses: present.map(({ name, oid, peeled }) => ({
        key: name,
        label: short(name),
        detail: (peeled ?? oid).slice(0, 8),
      })),
      lossesTitle: text("deleteRemote.list", { remote }),
      confirmLabel: text("deleteRemote.confirm", { remote }),
      command,
    });
    if (!confirmed) return;
    const result = await runOperation({
      repoId,
      title: text("deleteRemote.running", { remote }),
      command,
      run: async (opId) => accepted(await pushRefs(repoId, opId, remote, refs, {}, true)),
      success: text("deleteRemote.done", values),
    });
    done = result !== undefined;
  });
  return done;
}

export async function deleteEverywhere(repoId: RepoId, tags: readonly Tag[]): Promise<void> {
  if (await deleteOnRemote(repoId, tags)) await deleteTags(repoId, tags);
}

export async function push(
  repoId: RepoId,
  remote: string,
  refs: PushRef[],
  options: PushOptions,
  count: number,
  confirmed: boolean,
): Promise<void> {
  await runOperation({
    repoId,
    title: text("push.running", { remote }),
    command: pushCommand(remote, refs, options),
    run: async (opId) => accepted(await pushRefs(repoId, opId, remote, refs, options, confirmed)),
    success: text("push.done", { count, remote }),
  });
}
