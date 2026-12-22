/** The screens that edit the history: rebase, cherry-pick, reset, recovery and patches. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App, Desk } from "./app";

let desk: Desk;
let app: App;

beforeEach(() => {
  desk = new Desk();
});

afterEach(async ({ task }) => {
  if (app) {
    if (task.result?.state === "fail") await app.screenshot(`failed-${task.name}`).catch(() => {});
    await app.stop();
  }
  desk.remove();
});

const headOf = (folder: string) => desk.git(folder, "rev-parse", "HEAD");
const subjects = (folder: string, revision = "HEAD") =>
  desk.git(folder, "log", "--format=%s", revision).split("\n");

/** Opens a repository on its history. */
async function openHistory(folder: string): Promise<void> {
  app = await App.start(desk);
  await app.click("button", "Open a folder", { part: true });
  await app.fill("Folder", folder);
  await app.click("button", "Open");
  await app.find("tab", folder.split("/").at(-1) as string);
  await app.click("button", "History");
}

/** Chooses an action in the menu of a commit. */
async function onCommit(subject: string, action: string): Promise<void> {
  const row = await app.find("option", subject, { part: true });
  await row.click({ button: "right" });
  await app.click("menuitem", action, { part: true });
}

/** Four commits after the first one, each with its own file. */
function pages(name: string): { folder: string; oids: string[] } {
  const folder = desk.repository(name);
  const oids = ["one", "two", "three", "four"].map((page) =>
    desk.commit(folder, `${page}.txt`, `${page}\n`, `feat: page ${page}`),
  );
  return { folder, oids };
}

describe("an interactive rebase", () => {
  it("reorders and combines commits, compares, and is undone", async () => {
    const { folder } = pages("réorganiser");
    const before = headOf(folder);
    await openHistory(folder);
    await onCommit("feat: page two", "Reorganise from this commit");
    await app.find("button", "Rewrite the branch");
    // The newest is at the top: two goes above three.
    await app.click("option", "feat: page two", { part: true });
    await app.click("button", "Move up");
    await app.click("option", "feat: page four", { part: true });
    await app.click("button", "Combine with the previous one");
    await app.see("3 → 2 commits");
    expect(headOf(folder)).toBe(before);

    await app.click("button", "Rewrite the branch");
    await app.see("Branch rewritten: 3 → 2 commits");
    // The history on the screen follows.
    await app.see("4 commits");
    await app.see(headOf(folder).slice(0, 8));
    await app.screenshot("rebase-done");
    expect(subjects(folder)).toEqual([
      "feat: page two",
      "feat: page three",
      "feat: page one",
      "docs: describe the project",
    ]);
    expect(desk.git(folder, "log", "-1", "--format=%b")).toContain("feat: page four");
    expect(desk.git(folder, "show", "--format=", "--name-only", "HEAD").split("\n")).toEqual([
      "four.txt",
      "two.txt",
    ]);
    expect(desk.git(folder, "diff", before, "HEAD")).toBe("");

    await app.click("button", "Compare before and after");
    await app.find("heading", "main before and after");
    await app.see("feat: page three");
    await app.browser.keys("Escape");
    await app.click("button", "Undo: Rebase", { part: true });
    await app.see("Undone");
    expect(headOf(folder)).toBe(before);
    await app.see("5 commits");
  });

  it("stops at a commit, which becomes two", async () => {
    const folder = desk.repository("split");
    desk.write(join(folder, "été.txt"), "été\n");
    desk.write(join(folder, "README.md"), "# split\n\nMore\n");
    desk.git(folder, "add", "--all");
    desk.git(folder, "commit", "--quiet", "-m", "feat: two things", "--date=2020-05-04T10:00:00+0200");
    desk.commit(folder, "after.txt", "after\n", "feat: after");
    const before = headOf(folder);
    desk.write(join(folder, "scratch.txt"), "not in git\n");
    await openHistory(folder);
    await onCommit("feat: two things", "Stop here to change its files");
    await app.click("button", "Split into several commits");
    await app.see("Commit 1: choose its files");
    await app.tick("README.md");
    await app.click("button", "Commit 1 file");
    await app.see("Commit 2: choose its files");
    await app.click("button", "Commit the last file");
    await app.see("the commit became 2 commits");
    await app.click("button", "Continue");
    await app.see("Rebase completed");
    expect(subjects(folder)).toEqual([
      "feat: after",
      "feat: two things",
      "feat: two things",
      "docs: describe the project",
    ]);
    expect(
      desk.git(
        folder,
        "-c",
        "core.quotePath=false",
        "show",
        "--format=%ad",
        "--date=short",
        "--name-only",
        "HEAD~1",
      ),
    ).toBe("2020-05-04\n\nété.txt");
    expect(desk.git(folder, "diff", before, "HEAD")).toBe("");
    expect(desk.git(folder, "status", "--porcelain")).toBe("?? scratch.txt");
  });
});

describe("a direct action", () => {
  it("rewords an old commit", async () => {
    const { folder } = pages("reword");
    await openHistory(folder);
    await onCommit("feat: page two", "Change the message…");
    await app.find("dialog", "Change the message", { part: true });
    await app.fill("Message", "feat: the second page");
    await app.click("button", "Change the message");
    await app.see("Message changed, by a rebase");
    expect(subjects(folder).slice(0, 3)).toEqual([
      "feat: page four",
      "feat: page three",
      "feat: the second page",
    ]);
  });
});

describe("a cherry-pick", () => {
  it("copies a commit to the current branch, and is undone", async () => {
    const folder = desk.repository("pick");
    desk.git(folder, "switch", "--quiet", "--create", "feat/menu");
    desk.commit(folder, "menu.txt", "menu\n", "feat: a menu");
    desk.commit(folder, "other.txt", "other\n", "feat: something else");
    desk.git(folder, "switch", "--quiet", "main");
    const before = headOf(folder);
    await openHistory(folder);
    await onCommit("feat: a menu", "Copy to the current branch");
    await app.see("Commit copied to main");
    expect(subjects(folder)).toEqual(["feat: a menu", "docs: describe the project"]);
    expect(existsSync(join(folder, "other.txt"))).toBe(false);
    await app.click("button", "Undo: Cherry-pick", { part: true });
    await app.see("Undone");
    expect(headOf(folder)).toBe(before);
    expect(existsSync(join(folder, "menu.txt"))).toBe(false);
  });

  it("leads to the conflicts when it stops", async () => {
    const folder = desk.repository("pick-conflict");
    desk.git(folder, "switch", "--quiet", "--create", "feat/title");
    desk.commit(folder, "README.md", "# Theirs\n", "docs: their title");
    desk.git(folder, "switch", "--quiet", "main");
    const before = desk.commit(folder, "README.md", "# Ours\n", "docs: our title");
    await openHistory(folder);
    await onCommit("docs: their title", "Copy to the current branch");
    await app.click("button", "Abort");
    await app.goneFrom("button", "Abort");
    expect(headOf(folder)).toBe(before);
    expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("# Ours\n");
  });
});

describe("a reset", () => {
  it("says what is lost, moves the branch, and gives everything back", async () => {
    const { folder, oids } = pages("reset");
    const [, two] = oids;
    const before = headOf(folder);
    const file = join(folder, "one.txt");
    writeFileSync(file, "one, not finished\n");
    await openHistory(folder);
    await onCommit("feat: page two", "Move main to here (reset)");
    await app.tick("Make everything as in this commit");
    await app.see("one.txt");
    await app.click("button", "Discard 1 changed file and move");
    await app.see("main is now on");
    expect(headOf(folder)).toBe(two);
    expect(readFileSync(file, "utf8")).toBe("one\n");
    expect(existsSync(join(folder, "four.txt"))).toBe(false);

    await app.click("button", "Undo: Reset", { part: true });
    await app.see("Undone");
    expect(headOf(folder)).toBe(before);
    expect(readFileSync(file, "utf8")).toBe("one, not finished\n");
    expect(existsSync(join(folder, "four.txt"))).toBe(true);
  });
});

describe("the recovery", () => {
  it("finds a lost commit and brings it back on a branch", async () => {
    const folder = desk.repository("lost");
    desk.git(folder, "switch", "--quiet", "--create", "feat/lost");
    const lost = desk.commit(folder, "idée.txt", "idée\n", "feat: a precious idea");
    desk.git(folder, "switch", "--quiet", "main");
    desk.git(folder, "branch", "--quiet", "-D", "feat/lost");
    await openHistory(folder);
    await app.command("Find lost commits");
    await app.click("button", "Search for lost commits");
    await app.click("option", "feat: a precious idea", { part: true });
    await app.click("button", "Create a branch here");
    await app.fill("Name of the branch", "retrouvé");
    await app.click("button", "Create the branch");
    await app.see("retrouvé created");
    expect(desk.git(folder, "rev-parse", "refs/heads/retrouvé")).toBe(lost);
    expect(desk.git(folder, "branch", "--show-current")).toBe("main");
  });
});

describe("patches", () => {
  it("leave as files and come back as commits", async () => {
    const { folder, oids } = pages("patches");
    const [, , three, four] = oids;
    const target = desk.path("home");
    await openHistory(folder);
    await onCommit("feat: page four", "Save as a patch file");
    await app.fill("Folder", target);
    await app.click("button", "Save the patch files");
    await app.see("1 file written");
    const patch = readFileSync(join(target, "0001-feat-page-four.patch"), "utf8");
    expect(patch).toContain(`From ${four}`);

    desk.git(folder, "reset", "--quiet", "--hard", three as string);
    await app.click("tab", "Apply");
    await app.fill("Patch", patch);
    await app.see("It applies, and touches 1 file");
    await app.click("button", "Make 1 commit");
    await app.see("1 commit added from a patch");
    expect(subjects(folder)[0]).toBe("feat: page four");
    expect(readFileSync(join(folder, "four.txt"), "utf8")).toBe("four\n");
  });
});
