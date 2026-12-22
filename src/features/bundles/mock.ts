import type { BundleContent } from "@/bindings/BundleContent";
import type { BundleInfo } from "@/bindings/BundleInfo";
import type { BundleRefspec } from "@/bindings/BundleRefspec";
import { asOperation, logCommand, type MockHandlers, mockError, mockRepo, playProgress } from "@/ipc/mock";
import { headOf, newOid, refsChanged } from "@/ipc/mock/refs";
import { restorePoint } from "@/ipc/mock/worktree";
import type { RepoId } from "@/ipc/types";

type One = { repoId: RepoId; file: string };
type Running = One & { opId: string };

/** The files written during the session. Any other name is a bundle from a colleague. */
const written = new Map<string, BundleInfo>();

const received: BundleInfo = {
  heads: [
    { oid: newOid(), name: "refs/heads/feat/offline-map" },
    { oid: newOid(), name: "refs/heads/main" },
    { oid: newOid(), name: "refs/tags/v9.0.0" },
  ],
  prerequisites: [],
  isUsable: true,
  problem: null,
};

function infoOf(file: string): BundleInfo {
  if (/\.(txt|zip)$/.test(file)) throw mockError("invalidInput", `'${file}' is not a bundle`);
  if (file.includes("partial")) {
    const problem = "error: Repository lacks these prerequisite commits:";
    return { ...received, prerequisites: [newOid()], isUsable: false, problem };
  }
  return written.get(file) ?? received;
}

export const mockHandlers: MockHandlers = {
  bundle_create: asOperation(
    "bundle_create",
    async ({
      repoId,
      opId,
      file,
      content,
      confirmed,
    }: Running & { content: BundleContent | null; confirmed: boolean | null }) => {
      const repo = mockRepo(repoId);
      if (written.has(file) && !confirmed) throw mockError("confirmationRequired", "replacing a file");
      const { all, include = [], exclude = [] } = content ?? {};
      if (!all && include.length === 0) {
        throw mockError("invalidInput", "there is nothing to put in the bundle");
      }
      await playProgress(opId, repoId, ["Writing objects"], 900);
      const own = [
        { oid: headOf(repo).oid, name: "HEAD" },
        ...repo.branches.local.map(({ fullName, tip }) => ({ oid: tip.oid, name: fullName })),
        ...repo.branches.remote.map(({ fullName, tip }) => ({ oid: tip.oid, name: fullName })),
        ...repo.tags.map(({ fullName, target }) => ({ oid: target, name: fullName })),
      ];
      written.set(file, {
        heads: own.filter(({ name }) => all || include.includes(name)),
        prerequisites: exclude.length > 0 ? [newOid()] : [],
        isUsable: true,
        problem: null,
      });
      logCommand(repoId, ["bundle", "create", file, ...(all ? ["--all"] : include)], { durationMs: 910 });
    },
  ),
  bundle_verify: ({ repoId, file }: One) => {
    mockRepo(repoId);
    const info = infoOf(file);
    logCommand(repoId, ["bundle", "verify", "--quiet", file]);
    return info;
  },
  bundle_fetch: asOperation(
    "bundle_fetch",
    async ({ repoId, opId, file, refspecs }: Running & { refspecs: BundleRefspec[] }) => {
      const repo = mockRepo(repoId);
      const { heads } = infoOf(file);
      await playProgress(opId, repoId, ["Receiving objects"], 900);
      const { local } = repo.branches;
      const branchName = (name: string) => name.replace("refs/heads/", "");
      const refused = refspecs.find(
        ({ destination, force }) => !force && local.some((branch) => branch.fullName === destination),
      );
      if (refused) {
        throw mockError("nonFastForward", ` ! [rejected] ${refused.source} -> ${refused.destination}`);
      }
      restorePoint(repoId, "bundleFetch");
      for (const { source, destination } of refspecs) {
        const head = heads.find(({ name }) => name === source);
        if (!head || !destination.startsWith("refs/heads/")) continue;
        const { author, committer } = headOf(repo);
        const tip = {
          oid: head.oid,
          subject: "From the bundle",
          authorName: author.name,
          time: committer.time,
        };
        const known = local.find((branch) => branch.fullName === destination);
        if (known) known.tip = tip;
        else {
          local.push({
            name: branchName(destination),
            fullName: destination,
            isHead: false,
            upstream: null,
            worktree: null,
            tip,
          });
        }
      }
      logCommand(repoId, ["fetch", "--progress", file, ...refspecs.map((spec) => spec.source)]);
      refsChanged(repoId);
    },
  ),
};
