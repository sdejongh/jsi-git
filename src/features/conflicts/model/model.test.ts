import { describe, expect, it } from "vitest";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import type { Operation } from "@/bindings/Operation";
import type { RebaseState } from "@/bindings/RebaseState";
import { everyKind, textContent } from "../mockData";
import { remember } from "../store";
import { conflictOf, doubleRenameOf, outcomeOf } from "./files";
import { displayPath, fileName, imageType } from "./paths";
import { choiceText, compose, findMarkers, rawConflicts, toPieces, unsupportedCharacter } from "./regions";
import { describeOperation, progressOf, type SideContext } from "./sides";

const labels = { ours: "HEAD", theirs: "topic" };

describe("choices", () => {
  const content = textContent(["a\n", ["ours\n", "base\n", "theirs\n"], "b\n"], labels);
  const pieces = toPieces(content.regions);

  it.each([
    ["ours", "a\nours\nb\n"],
    ["theirs", "a\ntheirs\nb\n"],
    ["oursThenTheirs", "a\nours\ntheirs\nb\n"],
    ["theirsThenOurs", "a\ntheirs\nours\nb\n"],
    ["base", "a\nbase\nb\n"],
    ["neither", "a\nb\n"],
  ] as const)("%s", (type, expected) => {
    expect(compose(pieces, [{ type }])).toBe(expected);
  });

  it("gives nothing while a conflict has no choice", () => {
    expect(compose(pieces, [{ type: "unresolved" }])).toBeNull();
    expect(compose(pieces, [])).toBeNull();
  });

  it("keeps blocks on separate lines when a side has no final line break", () => {
    const [conflict] = toPieces(textContent([["x", "", "y"]], labels).regions).conflicts;
    expect(conflict && choiceText(conflict, { type: "oursThenTheirs" })).toBe("x\ny");
  });

  it("works with \\n whatever the file uses", () => {
    const windows = toPieces([{ type: "text", text: "a\r\nb\r\n" }]);
    expect(windows.texts).toEqual(["a\nb\n"]);
  });

  it("finds the conflicts as they are written in the file", () => {
    expect(rawConflicts(content)).toEqual(["<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> topic\n"]);
  });
});

describe("conflict markers", () => {
  it("reports the lines that look like markers", () => {
    expect(findMarkers("a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> topic\n")).toEqual([2, 6]);
    expect(findMarkers("a\r\n>>>>>>>\r\n")).toEqual([2]);
  });

  it("leaves alone what only looks like one", () => {
    expect(findMarkers("Title\n=======\n<<<<<<<<< x\n  <<<<<<< y\n")).toEqual([]);
  });
});

it("finds a character that a Latin-1 file cannot hold", () => {
  expect(unsupportedCharacter("prix : 5 €", "latin1")).toBe("€");
  expect(unsupportedCharacter("été", "latin1")).toBeNull();
  expect(unsupportedCharacter("prix : 5 €", "utf8")).toBeNull();
});

describe("paths", () => {
  it("shows bytes that are not UTF-8 without changing the path", () => {
    const path = "docs/r\u0000e9sum\u0000e9.txt";
    expect(displayPath(path)).toBe("docs/r\\xE9sum\\xE9.txt");
    expect(fileName(path)).toBe("r\\xE9sum\\xE9.txt");
  });

  it("shows control characters", () => {
    expect(displayPath("a\nb")).toBe("a␊b");
  });

  it("recognises images by their extension", () => {
    expect(imageType("a/B.PNG")).toBe("image/png");
    expect(imageType("a/b.svg")).toBeNull();
  });
});

describe("names of the sides", () => {
  const operation = (values: Partial<Operation>): Operation => ({
    kind: "merge",
    commits: [],
    branch: null,
    onto: null,
    step: null,
    total: null,
    ...values,
  });
  const context = (values: Partial<SideContext>): SideContext => ({
    operation: null,
    rebase: null,
    branch: "topic",
    headOid: "head",
    branches: [
      { name: "main", oid: "m1", isRemote: false },
      { name: "origin/main", oid: "m1", isRemote: true },
    ],
    subjectOf: (oid) => (oid === "c1" ? "my change" : null),
    labels: null,
    ...values,
  });

  it("puts the branch of the user first in a merge", () => {
    const info = describeOperation(context({ operation: operation({ commits: ["m1"] }) }));
    expect(info.ours).toMatchObject({ name: { type: "branch", name: "topic" }, role: "mergeOurs" });
    expect(info.theirs).toMatchObject({ name: { type: "branch", name: "main" }, role: "mergeTheirs" });
  });

  it("swaps them in a rebase: ours is the new base, theirs is a commit of the user", () => {
    const rebase = {
      branch: "topic",
      onto: "m1",
      commit: "c1",
      done: [{ type: "pick", commit: "c1" }],
      todo: [],
    } as unknown as RebaseState;
    const info = describeOperation(
      context({
        operation: operation({ kind: "rebase", onto: "m1", branch: "topic" }),
        rebase,
        branch: null,
      }),
    );
    expect(info.ours).toMatchObject({ name: { type: "branch", name: "main" }, role: "rebaseOnto" });
    expect(info.theirs).toMatchObject({
      name: { type: "commit", oid: "c1", subject: "my change" },
      role: "rebaseCommit",
      branch: "topic",
    });
  });

  it("says when the new base already has replayed commits", () => {
    const info = describeOperation(
      context({ operation: operation({ kind: "rebase", onto: "m1", commits: ["c1"], step: 3, total: 8 }) }),
    );
    expect(info.ours.role).toBe("rebaseOntoReplayed");
  });

  it("names the other side of a revert after what comes before the commit", () => {
    const info = describeOperation(context({ operation: operation({ kind: "revert", commits: ["c1"] }) }));
    expect(info.theirs.name).toEqual({ type: "beforeCommit", oid: "c1", subject: "my change" });
  });

  it("recognises a stash from the words git wrote", () => {
    const stash = { ours: "Updated upstream", theirs: "Stashed changes" };
    expect(describeOperation(context({ labels: stash })).situation).toBe("stash");
    expect(describeOperation(context({})).situation).toBe("loose");
  });

  it("counts the steps of a rebase from its lists, not from git", () => {
    const rebase = { done: [{}, {}], todo: [{}] } as unknown as RebaseState;
    expect(progressOf(operation({ step: 1, total: 1 }), rebase)).toEqual({ step: 2, total: 3 });
    expect(progressOf(operation({}), null)).toBeNull();
  });
});

describe("kinds of conflict", () => {
  const files = everyKind().map((fixture) => fixture.file);
  const find = (path: string) => files.find((file) => file.path === path) as ConflictedFile;

  it("says in one word why each file is in conflict", () => {
    expect(Object.fromEntries(files.map((file) => [displayPath(file.path), conflictOf(file)]))).toEqual({
      "src/map/Viewport.ts": "bothModified",
      "src/map/layers.ts": "bothAdded",
      "docs/offline.md": "deletedByOurs",
      "src/legacy/tiles.ts": "deletedByTheirs",
      "src/util/geo.ts": "renamedOldName",
      "src/geo/distance.ts": "renamedByOurs",
      "src/lib/geography.ts": "renamedByTheirs",
      "src/ui/SidePanel.tsx": "renamedAndDeletedByTheirs",
      "assets/marker.png": "binary",
      "assets/world.mbtiles": "binary",
      "config/current": "symlink",
      "vendor/proj": "submodule",
      "data/cities.json": "bothModified",
      "docs/r\\xE9sum\\xE9.txt": "bothModified",
    });
  });

  it("knows that taking the side without the file deletes it", () => {
    const file = find("docs/offline.md");
    expect(outcomeOf(file, "ours")).toBe("deleteFile");
    expect(outcomeOf(file, "theirs")).toBe("keepFile");
  });

  it("groups the names of a file renamed twice", () => {
    const rename = doubleRenameOf(find("src/lib/geography.ts"), files);
    expect(rename?.oldName).toBe("src/util/geo.ts");
    expect(rename?.names).toEqual({ ours: "src/geo/distance.ts", theirs: "src/lib/geography.ts" });
    expect(rename?.paths).toHaveLength(3);
  });
});

describe("files already resolved", () => {
  it("adds up within one step, and starts again at the next", () => {
    const first = remember(undefined, "rebase 1", ["a", "b"]);
    expect(remember(first, "rebase 1", ["b"]).paths).toEqual(["a", "b"]);
    expect(remember(first, "rebase 1", ["b", "c"]).paths).toEqual(["a", "b", "c"]);
    expect(remember(first, "rebase 2", ["c"]).paths).toEqual(["c"]);
  });

  it("does not mix two series of conflicts that have no operation", () => {
    const done = remember(remember(undefined, "", ["a"]), "", []);
    expect(done.paths).toEqual(["a"]);
    expect(remember(done, "", ["b"]).paths).toEqual(["b"]);
  });

  it("keeps the names of the sides after the last conflict", () => {
    const stash = { ours: "Updated upstream", theirs: "Stashed changes" };
    const seen = remember(undefined, "", ["a"], stash);
    expect(remember(seen, "", []).labels).toEqual(stash);
  });
});
