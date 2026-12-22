import type { BisectStartOptions } from "@/bindings/BisectStartOptions";
import type { BisectState } from "@/bindings/BisectState";
import type { BisectVerdict } from "@/bindings/BisectVerdict";
import { changed, logCommand, type MockHandlers, mockError, mockRepo, playProgress } from "@/ipc/mock";
import { emitMock } from "@/ipc/mock/core";
import { mockCommit } from "@/ipc/mock/files";
import type { RepoId } from "@/ipc/types";

interface Search {
  options: BisectStartOptions;
  bad: string | null;
  good: string[];
  skipped: string[];
  log: string[];
  setAside: boolean;
}

const searches = new Map<RepoId, Search>();

/** The first parents of the broken commit, down to a working one: newest first. */
function range(repoId: RepoId, search: Search): string[] {
  if (!search.bad) return [];
  const { commits } = mockRepo(repoId);
  const found: string[] = [];
  let oid: string | undefined = search.bad;
  while (oid && !search.good.includes(oid)) {
    found.push(oid);
    oid = commits.find((commit) => commit.oid === oid)?.parents[0];
  }
  return found;
}

function stateOf(repoId: RepoId): BisectState | null {
  const search = searches.get(repoId);
  if (!search) return null;
  const { bad, good, skipped, options } = search;
  const isReady = bad !== null && good.length > 0;
  const all = isReady ? range(repoId, search) : [];
  // The broken commit is known broken: it is only left to test what is below it.
  const untested = all.slice(1).filter((oid) => !skipped.includes(oid));
  let outcome: BisectState["outcome"] = null;
  if (isReady && untested.length === 0) {
    outcome =
      all.length === 1 && bad ? { type: "found", commit: bad } : { type: "inconclusive", candidates: all };
  }
  return {
    terms: { bad: options.badTerm ?? "bad", good: options.goodTerm ?? "good" },
    start: "main",
    current: isReady && !outcome ? (untested[Math.floor(untested.length / 2)] ?? null) : null,
    bad,
    good,
    skipped,
    paths: options.paths ?? [],
    remaining: isReady ? all.length : null,
    steps: isReady ? Math.ceil(Math.log2(Math.max(1, all.length))) : null,
    outcome,
    firstParent: options.firstParent ?? false,
    noCheckout: options.noCheckout ?? false,
    setAside: search.setAside,
  };
}

function refresh(repoId: RepoId) {
  const { summary } = mockRepo(repoId);
  summary.operations = searches.has(repoId)
    ? [{ kind: "bisect", commits: [], branch: "main", onto: null, step: null, total: null }]
    : [];
  changed(repoId, "operation", "refs", "status");
}

function answer(repoId: RepoId, verdict: BisectVerdict, oid: string) {
  const search = searches.get(repoId);
  if (!search) return;
  if (verdict === "bad") search.bad = oid;
  else if (verdict === "good") search.good.push(oid);
  else search.skipped.push(oid);
  search.log.push(`git bisect ${verdict} ${oid}`);
}

function start(repoId: RepoId, options: BisectStartOptions): BisectState {
  if (searches.has(repoId)) throw mockError("invalidInput", "a bisection is already in progress");
  const { files } = mockRepo(repoId);
  const isDirty = !options.noCheckout && files.some((file) => file.kind === "tracked");
  if (isDirty && !options.setAside) {
    throw mockError("dirtyWorktree", "commit or stash your changes before searching the history");
  }
  searches.set(repoId, {
    options,
    bad: null,
    good: [],
    skipped: [],
    log: ["git bisect start"],
    setAside: isDirty,
  });
  if (options.bad) answer(repoId, "bad", mockCommit(repoId, options.bad).oid);
  for (const good of options.good ?? []) answer(repoId, "good", mockCommit(repoId, good).oid);
  logCommand(repoId, ["bisect", "start"]);
  refresh(repoId);
  return stateOf(repoId) as BisectState;
}

function mark(repoId: RepoId, verdict: BisectVerdict, revisions: string[]): BisectState {
  const current = stateOf(repoId)?.current;
  const oids =
    revisions.length > 0 ? revisions.map((it) => mockCommit(repoId, it).oid) : current ? [current] : [];
  if (oids.length === 0) throw mockError("invalidInput", "there is no commit to mark");
  for (const oid of oids) answer(repoId, verdict, oid);
  logCommand(repoId, ["bisect", verdict, ...oids]);
  refresh(repoId);
  return stateOf(repoId) as BisectState;
}

export const mockHandlers: MockHandlers = {
  bisect_state: ({ repoId }: { repoId: RepoId }) => stateOf(repoId),
  bisect_candidates: ({ repoId }: { repoId: RepoId }) => {
    const search = searches.get(repoId);
    return search?.good.length ? range(repoId, search) : [];
  },
  bisect_start: ({ repoId, options }: { repoId: RepoId; options: BisectStartOptions }) =>
    start(repoId, options),
  bisect_mark: ({
    repoId,
    verdict,
    revisions,
  }: {
    repoId: RepoId;
    verdict: BisectVerdict;
    revisions: string[];
  }) => mark(repoId, verdict, revisions),
  bisect_reset: ({ repoId }: { repoId: RepoId }) => {
    const restored = searches.get(repoId)?.setAside ?? false;
    searches.delete(repoId);
    logCommand(repoId, ["bisect", "reset"]);
    refresh(repoId);
    return { restored, keptInStash: false };
  },
  bisect_log: ({ repoId }: { repoId: RepoId }) => `${searches.get(repoId)?.log.join("\n") ?? ""}\n`,
  bisect_replay: ({ repoId, log }: { repoId: RepoId; log: string }) => {
    searches.delete(repoId);
    start(repoId, {});
    for (const line of log.split("\n")) {
      const match = /^git bisect (good|bad|skip) (\S+)/.exec(line);
      if (match) answer(repoId, match[1] as BisectVerdict, mockCommit(repoId, match[2] ?? "").oid);
    }
    refresh(repoId);
    return stateOf(repoId);
  },
  bisect_run: async ({ repoId, command, opId }: { repoId: RepoId; command: string; opId: string }) => {
    let output = "";
    const print = (text: string) => {
      output += `${text}\n`;
      emitMock("console:output", { opId, stream: "stdout", text: `${text}\n` });
    };
    for (let test = 0; test < 20; test++) {
      const state = stateOf(repoId);
      if (!state?.current) break;
      print(`running '${command}' on ${state.current.slice(0, 8)}`);
      await playProgress(opId, repoId, ["Testing"], 400);
      // Commits of the older half work.
      const all = range(repoId, searches.get(repoId) as Search);
      const verdict = all.indexOf(state.current) > all.length / 3 ? "good" : "bad";
      print(`exit code ${verdict === "good" ? 0 : 1}`);
      mark(repoId, verdict, []);
    }
    return { output, state: stateOf(repoId) };
  },
};
