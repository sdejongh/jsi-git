import type { AddWorktreeOptions } from "@/bindings/AddWorktreeOptions";
import type { RemoveWorktreeOptions } from "@/bindings/RemoveWorktreeOptions";
import type { Worktree } from "@/bindings/Worktree";
import type { WorktreeCheckout } from "@/bindings/WorktreeCheckout";
import type { WorktreeContent } from "@/bindings/WorktreeContent";
import { asOperation, logCommand, type MockHandlers, mockError, mockRepo, pause } from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import { headOf, refsChanged } from "@/ipc/mock/refs";
import type { RepoId } from "@/ipc/types";

type Repo = { repoId: RepoId };
type One = Repo & { path: string };

interface Place {
  worktree: Worktree;
  content: WorktreeContent;
}
const clean: WorktreeContent = { changed: [], untracked: [], ignored: [], onlyHere: 0 };
const places = new WeakMap<MockRepo, Place[]>();

const place = (path: string, values: Partial<Worktree>, content: Partial<WorktreeContent> = {}): Place => ({
  worktree: {
    path,
    head: null,
    branch: null,
    isDetached: false,
    isBare: false,
    isMain: false,
    isCurrent: false,
    lockReason: null,
    prunableReason: null,
    ...values,
  },
  content: { ...clean, ...content },
});

/** The main folder, those of the branches checked out elsewhere, and for the first repository two more. */
function placesOf(repo: MockRepo): Place[] {
  const known = places.get(repo);
  if (known) return known;
  const { path, id } = repo.repo;
  const main = place(path, { isMain: true, isCurrent: true }, { ignored: ["target/"] });
  const others = repo.branches.local
    .filter((branch) => branch.worktree !== null && !branch.isHead)
    .map(({ name, worktree, tip }) =>
      place(
        worktree as string,
        { head: tip.oid, branch: name },
        id === "repo-1"
          ? { changed: ["src/limits.rs"], untracked: ["notes/"], ignored: [".env", "target/"] }
          : {},
      ),
    );
  const head = headOf(repo).oid;
  const seeded =
    id === "repo-1"
      ? [
          place(
            `${path}-bench`,
            { head, isDetached: true, lockReason: "On the external disk" },
            { onlyHere: 2 },
          ),
          place(`${path}-old`, {
            head,
            isDetached: true,
            prunableReason: "gitdir file points to non-existent location",
          }),
        ]
      : [];
  const all = [main, ...others, ...seeded];
  places.set(repo, all);
  return all;
}

function find(repo: MockRepo, path: string): Place {
  const found = placesOf(repo).find((item) => item.worktree.path === path);
  if (!found) throw mockError("pathNotFound", `fatal: '${path}' is not a working tree`);
  return found;
}

/** What the branches say of their worktrees follows the list. */
function save(repoId: RepoId, all: Place[]): void {
  const repo = mockRepo(repoId);
  places.set(repo, all);
  for (const branch of repo.branches.local) {
    if (branch.isHead) continue;
    branch.worktree = all.find(({ worktree }) => worktree.branch === branch.name)?.worktree.path ?? null;
  }
  refsChanged(repoId);
}

function list({ repoId }: Repo): Worktree[] {
  const repo = mockRepo(repoId);
  const { name, oid } = repo.summary.branch;
  return placesOf(repo).map(({ worktree }) =>
    worktree.isMain ? { ...worktree, branch: name, head: oid, isDetached: name === null } : worktree,
  );
}

async function add({
  repoId,
  path,
  checkout,
  options,
}: One & { checkout: WorktreeCheckout; options: AddWorktreeOptions | null }): Promise<void> {
  const repo = mockRepo(repoId);
  const all = placesOf(repo);
  await pause(250);
  if (all.some(({ worktree }) => worktree.path === path)) {
    throw mockError("alreadyExists", `fatal: '${path}' already exists`);
  }
  const { local } = repo.branches;
  const tip = headOf(repo);
  if (checkout.type === "branch") {
    const branch = local.find((item) => item.name === checkout.name);
    if (!branch) throw mockError("revisionNotFound", `fatal: invalid reference: ${checkout.name}`);
    if (branch.worktree && !options?.force) {
      throw mockError(
        "branchCheckedOut",
        `fatal: '${checkout.name}' is already used by worktree at '${branch.worktree}'`,
      );
    }
  } else if (checkout.type !== "detached") {
    if (local.some((item) => item.name === checkout.name)) {
      throw mockError("alreadyExists", `fatal: a branch named '${checkout.name}' already exists`);
    }
    if (checkout.type === "newBranch") {
      const { oid, subject, author, committer } = tip;
      local.push({
        name: checkout.name,
        fullName: `refs/heads/${checkout.name}`,
        isHead: false,
        upstream: null,
        worktree: path,
        tip: { oid, subject, authorName: author.name, time: committer.time },
      });
    }
  }
  logCommand(repoId, ["worktree", "add", "--", path]);
  const isDetached = checkout.type === "detached";
  const made = place(path, {
    head: checkout.type === "orphan" ? null : tip.oid,
    branch: isDetached ? null : checkout.name,
    isDetached,
    lockReason: options?.lock ? (options.lockReason ?? "") : null,
  });
  save(repoId, [...all, made]);
}

export const mockHandlers: MockHandlers = {
  worktree_list: list,
  worktree_content: ({ repoId, path }: One): WorktreeContent => {
    const repo = mockRepo(repoId);
    const { worktree, content } = find(repo, path);
    if (!worktree.isMain) return content;
    const of = (isTracked: boolean) =>
      repo.files.filter((file) => (file.kind === "tracked") === isTracked).map((file) => file.path);
    return { ...content, changed: of(true), untracked: of(false) };
  },
  worktree_add: asOperation("worktree_add", add),
  worktree_remove: asOperation(
    "worktree_remove",
    async ({
      repoId,
      path,
      options,
      confirmed,
    }: One & { options: RemoveWorktreeOptions | null; confirmed: boolean | null }) => {
      const repo = mockRepo(repoId);
      const found = find(repo, path);
      const { force = false, locked = false } = options ?? {};
      if ((force || locked) && !confirmed) throw mockError("confirmationRequired", "removing a worktree");
      await pause(200);
      if (found.worktree.isMain) throw mockError("unknown", `fatal: '${path}' is a main working tree`);
      if (found.worktree.lockReason !== null && !locked) {
        throw mockError("unknown", "fatal: cannot remove a locked working tree");
      }
      if (found.content.changed.length + found.content.untracked.length > 0 && !force && !locked) {
        throw mockError(
          "dirtyWorktree",
          `fatal: '${path}' contains modified or untracked files, use --force to delete it`,
        );
      }
      logCommand(repoId, ["worktree", "remove", ...(force ? ["--force"] : []), "--", path]);
      save(
        repoId,
        placesOf(repo).filter((item) => item !== found),
      );
    },
  ),
  worktree_move: asOperation(
    "worktree_move",
    async ({ repoId, path, newPath, force }: One & { newPath: string; force: boolean | null }) => {
      const repo = mockRepo(repoId);
      const found = find(repo, path);
      await pause(150);
      if (found.worktree.lockReason !== null && !force) {
        throw mockError("unknown", "fatal: cannot move a locked working tree");
      }
      found.worktree = { ...found.worktree, path: newPath };
      logCommand(repoId, ["worktree", "move", "--", path, newPath]);
      save(repoId, placesOf(repo));
    },
  ),
  worktree_lock: ({ repoId, path, reason }: One & { reason: string | null }) => {
    const repo = mockRepo(repoId);
    const found = find(repo, path);
    found.worktree = { ...found.worktree, lockReason: reason ?? "" };
    logCommand(repoId, ["worktree", "lock", "--", path]);
    save(repoId, placesOf(repo));
  },
  worktree_unlock: ({ repoId, path }: One) => {
    const repo = mockRepo(repoId);
    const found = find(repo, path);
    found.worktree = { ...found.worktree, lockReason: null };
    logCommand(repoId, ["worktree", "unlock", "--", path]);
    save(repoId, placesOf(repo));
  },
  worktree_prune: ({ repoId, dryRun, confirmed }: Repo & { dryRun: boolean; confirmed: boolean | null }) => {
    const all = placesOf(mockRepo(repoId));
    if (!dryRun && !confirmed) throw mockError("confirmationRequired", "pruning worktrees");
    const gone = all.filter(({ worktree }) => worktree.prunableReason !== null);
    logCommand(repoId, ["worktree", "prune", "--verbose", ...(dryRun ? ["--dry-run"] : [])]);
    if (!dryRun)
      save(
        repoId,
        all.filter((item) => !gone.includes(item)),
      );
    return gone.map(({ worktree }) => `Removing worktrees/${worktree.path}: ${worktree.prunableReason}`);
  },
  worktree_repair: asOperation("worktree_repair", ({ repoId, paths }: Repo & { paths: string[] }) => {
    const all = placesOf(mockRepo(repoId));
    const gone = all.find(({ worktree }) => worktree.prunableReason !== null);
    const [path] = paths;
    if (path && gone) gone.worktree = { ...gone.worktree, path, prunableReason: null };
    logCommand(repoId, ["worktree", "repair", "--", ...paths]);
    save(repoId, all);
  }),
};
