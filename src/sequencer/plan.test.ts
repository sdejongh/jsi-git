import { describe, expect, it } from "vitest";
import type { RebaseCommit } from "@/bindings/RebaseCommit";
import type { RebaseStep } from "@/bindings/RebaseStep";
import { type CheckContext, canStart, checkPlan } from "./checks";
import {
  byOid,
  defaultMessage,
  insert,
  meldTogether,
  moveBy,
  moveTo,
  type PlanItem,
  remove,
  setAction,
  setMessage,
  setUseMessage,
  toItems,
  toSteps,
} from "./plan";
import { baseId, simulate } from "./simulate";

const person = { name: "Robin", email: "robin@example.org", time: 0, utcOffset: 0 };
/** Commits a, b, c... each on top of the previous one, the first on "onto". */
function commit(oid: string, parents: string[], message = `Commit ${oid}`): RebaseCommit {
  const subject = message.split("\n")[0] ?? "";
  return { commit: { oid, parents, author: person, committer: person, subject, refs: [] }, message };
}
const list = [
  commit("a", ["onto"]),
  commit("b", ["a"], "Commit b\n\nWhy b."),
  commit("c", ["b"]),
  commit("d", ["c"]),
];
const commits = byOid(list);
const picks = (oids: string): RebaseStep[] => [...oids].map((oid) => ({ type: "pick", commit: oid }));
const plan = (oids = "abcd") => toItems(picks(oids), list);
const idOf = (items: readonly PlanItem[], oid: string) =>
  items.find((item) => "oid" in item && item.oid === oid)?.id as string;
const ids = (items: readonly PlanItem[], oids: string) => [...oids].map((oid) => idOf(items, oid));
const order = (items: readonly PlanItem[]) =>
  items.map((item) => ("oid" in item ? item.oid : item.kind)).join(" ");
const check = (items: readonly PlanItem[], context: Partial<CheckContext> = {}) =>
  checkPlan(items, { commits, result: simulate(items, commits, { onto: "onto" }), ...context });
const kinds = (items: readonly PlanItem[], context?: Partial<CheckContext>) =>
  check(items, context).map(({ kind }) => kind);

/** main: onto, m (merge of side, made of x and y, into a), z */
const merging = [
  commit("a", ["onto"]),
  commit("x", ["onto"]),
  commit("y", ["x"]),
  commit("m", ["a", "y"], "Merge branch 'side'"),
  commit("z", ["m"]),
];
const mergeSteps: RebaseStep[] = [
  { type: "label", name: "onto" },
  { type: "reset", target: "onto" },
  { type: "pick", commit: "x" },
  { type: "pick", commit: "y" },
  { type: "label", name: "side" },
  { type: "reset", target: "onto" },
  { type: "pick", commit: "a" },
  { type: "merge", commit: "m", heads: ["side"] },
  { type: "pick", commit: "z" },
];

describe("moving commits", () => {
  it("moves one, in both directions, and stops at the ends", () => {
    const items = plan();
    expect(order(moveBy(items, ids(items, "b"), 1))).toBe("a c b d");
    expect(order(moveBy(items, ids(items, "b"), -1))).toBe("b a c d");
    expect(order(moveBy(items, ids(items, "a"), -1))).toBe("a b c d");
    expect(order(moveBy(items, ids(items, "d"), 1))).toBe("a b c d");
  });

  it("moves several together, side by side or not", () => {
    const items = plan();
    expect(order(moveBy(items, ids(items, "bc"), 1))).toBe("a d b c");
    expect(order(moveBy(items, ids(items, "bd"), -1))).toBe("b a d c");
    const stuck = moveBy(items, ids(items, "ac"), -1);
    expect(order(stuck)).toBe("a c b d");
    expect(order(moveBy(stuck, ids(stuck, "ac"), -1))).toBe("a c b d");
  });

  it("gathers several at a place, in their order", () => {
    const items = plan();
    expect(order(moveTo(items, ids(items, "ca"), null))).toBe("b d a c");
    expect(order(moveTo(items, ids(items, "bd"), idOf(items, "a")))).toBe("b d a c");
    expect(order(moveTo(items, ids(items, "bd"), idOf(items, "b")))).toBe("a b d c");
  });

  it("keeps melded commits with the one that receives them", () => {
    const items = plan();
    const melded = setAction(items, ids(items, "c"), "fixup", commits);
    expect(order(moveBy(melded, ids(melded, "b"), -1))).toBe("b c a d");
    expect(order(moveBy(melded, ids(melded, "a"), 1))).toBe("b c a d");
    expect(order(moveBy(melded, ids(melded, "d"), -1))).toBe("a d b c");
    expect(order(moveTo(melded, ids(melded, "d"), idOf(melded, "c")))).toBe("a b c d");
  });

  it("moves a melded commit alone to another receiver", () => {
    const items = plan();
    const melded = setAction(items, ids(items, "c"), "fixup", commits);
    expect(order(moveBy(melded, ids(melded, "c"), 1))).toBe("a b d c");
    expect(order(moveTo(melded, ids(melded, "c"), idOf(melded, "b")))).toBe("a c b d");
  });
});

describe("messages", () => {
  it("adds those of squashed commits, and forgets those of fixups", () => {
    const items = plan();
    const squashed = setAction(items, ids(items, "bc"), "squash", commits);
    expect(defaultMessage(squashed, 0, commits)).toBe("Commit a\n\nCommit b\n\nWhy b.\n\nCommit c");
    const fixed = setAction(items, ids(items, "bc"), "fixup", commits);
    expect(defaultMessage(fixed, 0, commits)).toBe("Commit a");
    expect(defaultMessage(setUseMessage(fixed, idOf(fixed, "b"), true), 0, commits)).toBe(
      "Commit b\n\nWhy b.",
    );
  });

  it("leaves out the first line of an automatic message", () => {
    const pending = [commit("a", ["onto"]), commit("s", ["a"], "squash! Commit a\n\nAlso this.")];
    const items = toItems(picks("as"), pending);
    const melded = setAction(items, [idOf(items, "s")], "squash", byOid(pending));
    expect(defaultMessage(melded, 0, byOid(pending))).toBe("Commit a\n\nAlso this.");
  });

  it("gives git the message of a group with its last commit", () => {
    const items = plan("abc");
    const squashed = setAction(items, ids(items, "bc"), "squash", commits);
    expect(toSteps(setMessage(squashed, idOf(items, "c"), "All of it"), commits)).toEqual([
      { type: "pick", commit: "a" },
      { type: "squash", commit: "b" },
      { type: "squash", commit: "c", message: "All of it" },
    ]);
  });

  it("completes a message written before another commit is squashed", () => {
    const items = plan("ac");
    const reworded = setMessage(items, idOf(items, "a"), "Better");
    const squashed = setAction(reworded, ids(items, "c"), "squash", commits);
    expect(toSteps(squashed, commits).at(-1)).toEqual({
      type: "squash",
      commit: "c",
      message: "Better\n\nCommit c",
    });
  });

  it("does not reword a commit whose message is the same", () => {
    const items = plan("a");
    expect(toSteps(setAction(items, ids(items, "a"), "reword", commits), commits)).toEqual(picks("a"));
    expect(toSteps(setMessage(items, idOf(items, "a"), "Other"), commits)).toEqual([
      { type: "reword", commit: "a", message: "Other" },
    ]);
  });
});

describe("reading and writing the list of git", () => {
  it.each<[string, RebaseStep[]]>([
    ["picks", picks("abcd")],
    [
      "each action",
      [
        { type: "reword", commit: "a", message: "New" },
        { type: "edit", commit: "b" },
        { type: "fixup", commit: "c", useMessage: true },
        { type: "drop", commit: "d" },
      ],
    ],
    [
      "commands and branches",
      [
        { type: "pick", commit: "a" },
        { type: "exec", command: "npm test" },
        { type: "updateRef", name: "refs/heads/first" },
        { type: "pick", commit: "b" },
        { type: "break" },
      ],
    ],
    [
      "a message for the commit already made",
      [
        { type: "message", message: "Done" },
        { type: "pick", commit: "d" },
      ],
    ],
  ])("changes nothing to %s", (_, steps) => {
    expect(toSteps(toItems(steps, list), commits)).toEqual(steps);
  });

  it("keeps the merges, with their labels", () => {
    expect(toSteps(toItems(mergeSteps, merging), byOid(merging))).toEqual(mergeSteps);
  });

  it("drops the labels of a history without merges", () => {
    const steps = [
      { type: "label", name: "onto" },
      { type: "reset", target: "onto" },
      ...picks("ab"),
    ] as RebaseStep[];
    expect(toSteps(toItems(steps, list), commits)).toEqual(picks("ab"));
  });

  it("recognises short ids", () => {
    const long = [commit("abcdef0123456789", ["onto"])];
    const [item] = toItems([{ type: "pick", commit: "abcdef0" }], long);
    expect(item).toMatchObject({ oid: "abcdef0123456789" });
  });
});

describe("melding", () => {
  it("brings distant commits next to the oldest", () => {
    const items = plan();
    const melded = meldTogether(items, ids(items, "db"), "squash", commits);
    expect(toSteps(melded, commits)).toEqual([
      { type: "pick", commit: "a" },
      { type: "pick", commit: "b" },
      { type: "squash", commit: "d" },
      { type: "pick", commit: "c" },
    ]);
  });

  it("goes before the commands that follow the commit", () => {
    const items = plan("ab");
    const { items: withTest } = insert(items, { kind: "exec", command: "npm test" }, idOf(items, "a"));
    const melded = setAction(withTest, ids(items, "b"), "fixup", commits);
    expect(order(melded)).toBe("a b exec");
  });

  it("runs an added command after the whole group", () => {
    const items = plan("abc");
    const melded = setAction(items, ids(items, "b"), "fixup", commits);
    expect(order(insert(melded, { kind: "break" }, idOf(items, "a")).items)).toBe("a b break c");
    expect(order(remove(insert(melded, { kind: "break" }, undefined).items, ids(items, "c")))).toBe(
      "a b c break",
    );
  });
});

describe("result", () => {
  const run = (items: readonly PlanItem[], isForced = false) =>
    simulate(items, commits, { onto: "onto", isForced });

  it("keeps the commits before the first change", () => {
    const items = plan();
    expect(run(items).commits.map(({ isUnchanged }) => isUnchanged)).toEqual([true, true, true, true]);
    expect(run(items, true).commits.some(({ isUnchanged }) => isUnchanged)).toBe(false);
    const melded = setAction(items, ids(items, "c"), "squash", commits);
    expect(run(melded).commits.map(({ sources, isUnchanged }) => [sources.join(""), isUnchanged])).toEqual([
      ["a", true],
      ["bc", false],
      ["d", false],
    ]);
    const reworded = setMessage(items, idOf(items, "b"), "Other");
    expect(run(reworded).commits.map(({ isUnchanged }) => isUnchanged)).toEqual([true, false, false, false]);
  });

  it("ends on the base when nothing is kept", () => {
    const items = plan("ab");
    const result = run(setAction(items, ids(items, "ab"), "drop", commits));
    expect(result).toMatchObject({ commits: [], tip: baseId, dropped: ["a", "b"] });
  });

  it("follows merges, and finds what a removed merge leaves out", () => {
    const known = byOid(merging);
    const items = toItems(mergeSteps, merging);
    const result = simulate(items, known, { onto: "onto" });
    expect(result.lost).toEqual([]);
    expect(result.commits.every(({ isUnchanged }) => isUnchanged)).toBe(true);
    const merge = result.commits.find(({ isMerge }) => isMerge);
    expect(merge?.parents).toEqual([idOf(items, "a"), idOf(items, "y")]);
    const without = simulate(setAction(items, ids(items, "m"), "drop", known), known, { onto: "onto" });
    expect(without.lost).toEqual(["x", "y"]);
    expect(without.commits.map(({ sources }) => sources.join(""))).toEqual(["a", "z"]);
  });

  it("shows where branches go and where the rebase stops", () => {
    const steps: RebaseStep[] = [
      { type: "edit", commit: "a" },
      { type: "updateRef", name: "refs/heads/first" },
      { type: "pick", commit: "b" },
      { type: "break" },
    ];
    expect(run(toItems(steps, list)).commits).toMatchObject([
      { stops: true, branches: ["first"] },
      { stops: true, branches: [] },
    ]);
  });
});

describe("checks", () => {
  it("accepts a plan as git gives it", () => {
    expect(check(plan())).toEqual([]);
    expect(check(toItems(mergeSteps, merging), { commits: byOid(merging) })).toEqual([]);
  });

  it.each(["squash", "fixup"] as const)("refuses a %s without a commit before it", (action) => {
    const items = plan();
    const problems = check(setAction(items, ids(items, "a"), action, commits));
    expect(problems).toMatchObject([{ kind: "meldFirst", level: "error", items: ids(items, "a") }]);
    expect(canStart(problems)).toBe(false);
  });

  it("refuses to meld when only dropped commits come before", () => {
    const items = plan("abc");
    const dropped = setAction(items, ids(items, "a"), "drop", commits);
    expect(kinds(setAction(dropped, ids(items, "b"), "fixup", commits))).toContain("meldFirst");
  });

  it("refuses a melded commit moved to the start, alone or with others", () => {
    const items = plan();
    const melded = setAction(items, ids(items, "bc"), "fixup", commits);
    expect(kinds(moveTo(melded, ids(items, "bc"), idOf(items, "a")))).toContain("meldFirst");
  });

  it("refuses to meld at the start of a side branch", () => {
    const items = toItems(mergeSteps, merging);
    expect(
      kinds(setAction(items, ids(items, "x"), "fixup", byOid(merging)), { commits: byOid(merging) }),
    ).toContain("meldFirst");
  });

  it("accepts to complete the commit already made while a rebase is stopped", () => {
    const items = plan("ab");
    const melded = setAction(items, ids(items, "a"), "fixup", commits);
    expect(kinds(melded, { isContinuing: true })).toEqual([]);
  });

  it("refuses a merge of something that comes later", () => {
    const items = toItems(mergeSteps, merging);
    const early = [
      ...items.filter((item) => item.kind === "merge"),
      ...items.filter((item) => item.kind !== "merge"),
    ];
    expect(check(early, { commits: byOid(merging) })[0]).toMatchObject({
      kind: "unknownLabel",
      names: ["side"],
    });
  });

  it("refuses empty messages and commands", () => {
    const items = plan("ab");
    expect(kinds(setMessage(items, idOf(items, "a"), "  \n"))).toContain("emptyMessage");
    expect(kinds(insert(items, { kind: "exec", command: " " }, undefined).items)).toContain("badCommand");
    expect(kinds(insert(items, { kind: "exec", command: "a\nb" }, undefined).items)).toContain("badCommand");
    expect(kinds([])).toContain("nothing");
  });

  it("says which published commits are replaced, not those that stay", () => {
    const items = plan();
    const published = new Set(["a", "b", "c"]);
    expect(kinds(items, { published })).toEqual([]);
    const reworded = setMessage(items, idOf(items, "b"), "Other");
    expect(check(reworded, { published })).toMatchObject([
      { kind: "published", level: "warning", count: 2, items: ids(items, "bc") },
    ]);
  });

  it("says which branches stay on the old commits", () => {
    const steps: RebaseStep[] = [
      { type: "reword", commit: "a", message: "Other" },
      { type: "updateRef", name: "refs/heads/first" },
      { type: "pick", commit: "b" },
    ];
    const items = toItems(steps, list);
    const branches = [
      { name: "first", oid: "a" },
      { name: "second", oid: "b" },
      { name: "elsewhere", oid: "z" },
    ];
    expect(check(items, { branches })).toMatchObject([{ kind: "branchLeftBehind", names: ["second"] }]);
  });

  it("warns before leaving commits out", () => {
    const items = plan("ab");
    expect(kinds(setAction(items, ids(items, "ab"), "drop", commits))).toEqual(["allDropped"]);
    const known = byOid(merging);
    const merges = toItems(mergeSteps, merging);
    const without = setAction(merges, ids(merges, "m"), "drop", known);
    const result = simulate(without, known, { onto: "onto" });
    expect(kinds(without, { commits: known, result })).toEqual(["lost"]);
  });

  it("expects conflicts where commits that change the same file change places", () => {
    const initial = plan();
    const files = new Map([
      ["a", ["x.ts"]],
      ["b", ["y.ts"]],
      ["c", ["x.ts", "z.ts"]],
      ["d", []],
    ]);
    const context = { files, initial };
    expect(kinds(moveBy(initial, ids(initial, "b"), 1), context)).toEqual(["emptyCommit"]);
    const moved = moveTo(initial, ids(initial, "c"), idOf(initial, "a"));
    expect(check(moved, context)[0]).toMatchObject({ kind: "mayConflict", names: ["x.ts"], level: "note" });
    const dropped = setAction(initial, ids(initial, "a"), "drop", commits);
    expect(check(dropped, context)[0]).toMatchObject({ kind: "mayConflict", items: ids(initial, "c") });
  });

  it("refuses local changes unless they are set aside", () => {
    expect(canStart(check(plan(), { localChanges: 2 }))).toBe(false);
    expect(canStart(check(plan(), { localChanges: 2, isStashing: true }))).toBe(true);
  });

  it("notices pending fixups", () => {
    const pending = [commit("a", ["onto"]), commit("f", ["a"], "fixup! Commit a")];
    const items = toItems(picks("af"), pending);
    expect(kinds(items, { commits: byOid(pending) })).toEqual(["pendingFixups"]);
  });
});
