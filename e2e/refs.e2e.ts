import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App, Desk } from "./app";

let desk: Desk;
let app: App | undefined;

beforeEach(() => {
  desk = new Desk();
});

afterEach(async ({ task }) => {
  if (task.result?.state === "fail") await app?.screenshot(`failed-${task.name}`).catch(() => {});
  await app?.stop();
  app = undefined;
  desk.remove();
});

/** Opens a repository from the welcome screen, on one of its views. */
async function open(folder: string, view?: string): Promise<App> {
  const started = await App.start(desk);
  app = started;
  await started.click("button", "Open a folder", { part: true });
  await started.fill("Folder", folder);
  await started.click("button", "Open");
  await started.find("tab", folder.split("/").at(-1) as string);
  if (view) await started.click("button", view);
  return started;
}

const oidOf = (folder: string, revision: string) => {
  try {
    return desk.git(folder, "rev-parse", "--verify", "--quiet", revision);
  } catch {
    return null;
  }
};
const branchOf = (folder: string) => desk.git(folder, "branch", "--show-current");
const parentsOf = (folder: string) => desk.git(folder, "log", "-1", "--format=%P").split(" ");
const read = (...parts: string[]) => readFileSync(join(...parts), "utf8");

/** Chooses a branch, a tag or a commit in a field that proposes them. */
async function pick(on: App, field: string, name: string): Promise<void> {
  await on.fill(field, name);
  await on.click("option", name, { part: true });
}

/** Makes a branch with one commit, and comes back. */
function branchWith(folder: string, name: string, file: string, content: string): string {
  desk.git(folder, "switch", "--quiet", "--create", name);
  const oid = desk.commit(folder, file, content, `feat: ${name}`);
  desk.git(folder, "switch", "--quiet", "main");
  return oid;
}

describe("branches", () => {
  it("creates one, says what deleting it would lose, and brings it back", async () => {
    const folder = desk.repository("garden");
    const ui = await open(folder, "Branches");
    await ui.click("button", "New");
    await ui.fill("Name", "feat/roses");
    await ui.click("button", "Create and switch");
    await ui.find("button", "Current branch: feat/roses. Switch branch");
    expect(branchOf(folder)).toBe("feat/roses");

    const roses = desk.commit(folder, "roses.txt", "red\n", "feat: plant roses");
    desk.git(folder, "switch", "--quiet", "main");
    await ui.find("button", "Current branch: main. Switch branch");
    await ui.click("treeitem", "feat/roses", { part: true });
    await ui.browser.keys("Delete");
    await ui.see("Delete feat/roses and its commits?");
    await ui.see("feat: plant roses");
    expect(oidOf(folder, "feat/roses")).toBe(roses);
    await ui.click("button", "Delete with its commits");
    await ui.see("feat/roses deleted");
    expect(oidOf(folder, "refs/heads/feat/roses")).toBeNull();
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(oidOf(folder, "refs/heads/feat/roses")).toBe(roses);
  });

  it("starts one from the header, by typing a name that is free", async () => {
    const folder = desk.repository("hill");
    const head = desk.commit(folder, "a.txt", "a\n", "feat: a");
    const ui = await open(folder);
    await ui.click("button", "Current branch: main. Switch branch");
    await ui.find("button", "New branch from main…");
    await ui.browser.$("//input[@role='combobox']").setValue("feat/view point");
    await ui.find("option", "Create the branch “feat/view-point”");
    await ui.browser.keys("Enter");
    await ui.find("button", "Current branch: feat/view-point. Switch branch");
    expect(branchOf(folder)).toBe("feat/view-point");
    expect(oidOf(folder, "HEAD")).toBe(head);

    // The same menu, with all the options.
    await ui.click("button", "Current branch: feat/view-point. Switch branch");
    await ui.click("button", "New branch from feat/view-point…");
    await ui.fill("Name", "second");
    await ui.click("button", "Create and switch");
    await ui.find("button", "Current branch: second. Switch branch");
    expect(oidOf(folder, "second")).toBe(head);
  });

  it("starts one from a commit of the history, by its menu and by its details", async () => {
    const folder = desk.repository("valley");
    const older = desk.commit(folder, "a.txt", "a\n", "feat: the older one");
    const newer = desk.commit(folder, "b.txt", "b\n", "feat: the newer one");
    const ui = await open(folder, "History");
    const row = await ui.find("option", "feat: the older one", { part: true });
    await row.click({ button: "right" });
    await ui.click("menuitem", "New branch from this commit…");
    await ui.fill("Name", "from-menu");
    await ui.click("button", "Create and switch");
    await ui.find("button", "Current branch: from-menu. Switch branch");
    expect(oidOf(folder, "from-menu")).toBe(older);

    // The commit HEAD was on has it too.
    await ui.click("option", "feat: the newer one", { part: true });
    await ui.click("button", "New branch from this commit…");
    await ui.fill("Name", "from-details");
    await ui.click("button", "Create and switch");
    await ui.find("button", "Current branch: from-details. Switch branch");
    expect(oidOf(folder, "from-details")).toBe(newer);
    expect(oidOf(folder, "main")).toBe(newer);
  });

  it("deletes a merged one at once, and never the one of the server that moved", async () => {
    const { folder, remote, colleague, publish } = desk.share("orchard");
    desk.git(folder, "branch", "done");
    desk.git(colleague, "switch", "--quiet", "--create", "feat/pears");
    publish("pears.txt", "one\n", "feat: pears");
    desk.git(folder, "fetch", "--quiet");
    const ui = await open(folder, "Branches");
    await ui.click("treeitem", "done", { part: true });
    await ui.browser.keys("Delete");
    await ui.see("done deleted");
    expect(oidOf(folder, "refs/heads/done")).toBeNull();

    const newer = publish("pears.txt", "two\n", "feat: more pears");
    const remove = async () => {
      await ui.click("treeitem", "feat/pears", { part: true });
      await ui.browser.keys("Delete");
      await ui.see("Delete feat/pears on origin?");
      await ui.see("1 commit found nowhere else");
      await ui.click("button", "Delete on origin");
    };
    await remove();
    await ui.see("Someone else pushed in the meantime");
    expect(oidOf(remote, "feat/pears")).toBe(newer);
  });

  it("moves one forward without switching to it", async () => {
    const { folder, publish } = desk.share("meadow");
    desk.git(folder, "switch", "--quiet", "--create", "topic");
    const theirs = publish("a.txt", "a\n", "feat: from a colleague");
    desk.git(folder, "fetch", "--quiet");
    const ui = await open(folder, "Branches");
    await ui.command("Bring all branches up to date");
    await ui.see("main is up to date with origin/main");
    expect(oidOf(folder, "main")).toBe(theirs);
    expect(branchOf(folder)).toBe("topic");
  });
});

describe("merge and rebase", () => {
  it("shows what will happen, merges with a commit, and undoes it", async () => {
    const folder = desk.repository("river");
    const before = oidOf(folder, "HEAD");
    const theirs = branchWith(folder, "feat/bridge", "bridge.txt", "stone\n");
    const ui = await open(folder);
    await ui.command("Merge into the current branch");
    await pick(ui, "Choose a branch, a tag or a commit", "feat/bridge");
    await ui.see("main will move forward to feat/bridge");
    await ui.click("radio", "Always make a merge commit", { part: true });
    await ui.see("A merge commit will join feat/bridge and main");
    await ui.click("button", "Merge");
    await ui.see("feat/bridge merged into main");
    expect(parentsOf(folder)).toEqual([before, theirs]);
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(oidOf(folder, "HEAD")).toBe(before);
  });

  it("announces the conflicts, then leads to them", async () => {
    const folder = desk.repository("delta");
    branchWith(folder, "feat/title", "README.md", "# Theirs\n");
    desk.commit(folder, "README.md", "# Ours\n", "docs: our title");
    const ui = await open(folder);
    await ui.command("Merge into the current branch");
    await pick(ui, "Choose a branch, a tag or a commit", "feat/title");
    await ui.see("1 file will need your decision");
    expect(existsSync(join(folder, ".git/MERGE_HEAD"))).toBe(false);
    await ui.click("button", "Merge and resolve conflicts");
    await ui.see("Merging feat/title into main");
    expect(existsSync(join(folder, ".git/MERGE_HEAD"))).toBe(true);
  });

  it("rebases the current branch", async () => {
    const folder = desk.repository("canal");
    branchWith(folder, "topic", "topic.txt", "topic\n");
    const main = desk.commit(folder, "main.txt", "main\n", "feat: main goes on");
    desk.git(folder, "switch", "--quiet", "topic");
    const ui = await open(folder);
    await ui.command("Rebase the current branch");
    await pick(ui, "On top of", "main");
    await ui.see("1 commit will be replayed on top of main");
    await ui.click("button", "Rebase");
    await ui.see("topic now starts from main");
    expect(parentsOf(folder)).toEqual([main]);
  });
});

describe("stashes", () => {
  it("puts everything aside, takes back one file, then all of it", async () => {
    const folder = desk.repository("attic");
    desk.commit(folder, "plan à revoir.txt", "one\n", "docs: a plan");
    desk.write(join(folder, "plan à revoir.txt"), "two\n");
    desk.write(join(folder, "new file.txt"), "new\n");
    const ui = await open(folder, "Stashes");
    await ui.click("button", "New");
    await ui.click("button", "Put aside");
    await ui.see("Your changes are in a stash");
    expect(desk.git(folder, "status", "--porcelain")).toBe("");

    await ui.browser.$("//*[@role='listbox' and @aria-label='Stashes']//*[@role='option']").click();
    await ui.see("new file.txt");
    await ui.click("checkbox", "plan à revoir.txt", { part: true });
    await ui.click("button", "Take back 1 file");
    await ui.see("1 file taken from the stash");
    expect(read(folder, "plan à revoir.txt")).toBe("two\n");
    expect(existsSync(join(folder, "new file.txt"))).toBe(false);
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(read(folder, "plan à revoir.txt")).toBe("one\n");

    await ui.click("button", "Apply and delete");
    await ui.see("The changes are back, and the stash is deleted");
    expect(read(folder, "plan à revoir.txt")).toBe("two\n");
    expect(read(folder, "new file.txt")).toBe("new\n");
    expect(desk.git(folder, "stash", "list")).toBe("");
  });

  it("deletes one, and brings it back", async () => {
    const folder = desk.repository("cellar");
    desk.write(join(folder, "README.md"), "# changed\n");
    desk.git(folder, "stash", "push", "--quiet", "-m", "half done");
    const stash = oidOf(folder, "stash@{0}");
    const ui = await open(folder, "Stashes");
    await ui.click("option", "half done", { part: true });
    await ui.browser.keys("Delete");
    await ui.see("Stash deleted: half done");
    expect(desk.git(folder, "stash", "list")).toBe("");
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(oidOf(folder, "stash@{0}")).toBe(stash);
  });
});

describe("tags", () => {
  it("creates one with a message, pushes it, and deletes it here then there", async () => {
    const { folder, remote } = desk.share("library");
    const ui = await open(folder, "Tags");
    await ui.click("button", "New");
    await ui.fill("Name", "v1.0.0");
    await ui.fill("Message", "First version");
    await ui.click("button", "Create");
    await ui.see("Tag v1.0.0 created");
    expect(desk.git(folder, "for-each-ref", "--format=%(objecttype) %(subject)", "refs/tags/v1.0.0")).toBe(
      "tag First version",
    );
    await ui.command("Push tags");
    await ui.see("not on origin yet");
    await ui.click("button", "Push 1 tag");
    await ui.see("1 tag pushed to origin");
    expect(oidOf(remote, "v1.0.0")).toBe(oidOf(folder, "v1.0.0"));

    await ui.click("option", "v1.0.0", { part: true });
    await ui.more();
    await ui.click("menuitem", "Delete on the remote…");
    await ui.see("Delete the tag v1.0.0 on origin?");
    await ui.click("button", "Delete on origin");
    await ui.see("Tag v1.0.0 deleted on origin");
    expect(oidOf(remote, "refs/tags/v1.0.0")).toBeNull();
    expect(oidOf(folder, "refs/tags/v1.0.0")).not.toBeNull();

    await ui.click("option", "v1.0.0", { part: true });
    await ui.browser.keys("Delete");
    // Not "deleted on origin", which is still on the screen.
    await ui.browser
      .$("(//*[normalize-space(.)='Tag v1.0.0 deleted'])[last()]")
      .waitForExist({ timeout: 15_000 });
    expect(oidOf(folder, "refs/tags/v1.0.0")).toBeNull();
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(oidOf(folder, "refs/tags/v1.0.0")).not.toBeNull();
  });
});

describe("remotes", () => {
  it("adds one, asks its server, and asks before it removes it", async () => {
    const { remote } = desk.share("source");
    const folder = desk.repository("copy");
    const ui = await open(folder);
    await ui.command("Remotes");
    await ui.click("button", "Add");
    await ui.fill("Address", remote);
    await ui.browser.$("//*[@role='dialog']//button[normalize-space(.)='Add']").click();
    await ui.see("origin added");
    expect(desk.git(folder, "remote", "get-url", "origin")).toBe(remote);
    expect(oidOf(folder, "origin/main")).not.toBeNull();

    await ui.click("option", "origin", { part: true });
    await ui.click("button", "Ask the server");
    await ui.see("The connection works. Default branch: main.");
    await ui.click("option", "origin", { part: true });
    await ui.browser.keys("Delete");
    await ui.see("Remove origin?");
    expect(desk.git(folder, "remote")).toBe("origin");
    await ui.click("button", "Remove origin");
    await ui.see("origin removed");
    expect(desk.git(folder, "remote")).toBe("");
  });

  it("replaces what the server has only if nobody pushed since", async () => {
    const { folder, remote, publish } = desk.share("wall");
    const seen = publish("theirs.txt", "one\n", "feat: a first commit of a colleague");
    desk.git(folder, "fetch", "--quiet");
    const ours = desk.commit(folder, "ours.txt", "ours\n", "feat: from here");
    const ui = await open(folder);
    const replace = async () => {
      await ui.command("Push with options");
      await ui.see("origin has 1 commit that you do not have");
      await ui.click("radio", "Replace, unless someone pushed since", { part: true });
      await ui.click("button", "Replace");
      await ui.see("Replace main on origin?");
      await ui.see("feat: a first commit of a colleague");
      await ui.browser.$("//*[@role='alertdialog']//button[normalize-space(.)='Replace']").click();
    };
    const newer = publish("theirs.txt", "two\n", "feat: a commit that nobody has seen here");
    await replace();
    await ui.see("Someone else pushed in the meantime");
    expect(oidOf(remote, "main")).toBe(newer);

    // The colleague takes it back: the server has again what is on the screen.
    desk.git(remote, "update-ref", "refs/heads/main", seen);
    await replace();
    await ui.see("main pushed to origin");
    expect(oidOf(remote, "main")).toBe(ours);
  });

  it("does not send a branch to the one it was started from", async () => {
    const { folder, remote } = desk.share("fork");
    const main = oidOf(remote, "main");
    desk.git(folder, "switch", "--quiet", "--create", "topic", "--track", "origin/main");
    const ours = desk.commit(folder, "topic.txt", "topic\n", "feat: a topic");
    const ui = await open(folder);
    await ui.command("Push with options");
    await ui.see("New on the server");
    await ui.browser.$("//*[@role='dialog']//button[normalize-space(.)='Push']").click();
    await ui.see("topic pushed to origin");
    expect(oidOf(remote, "topic")).toBe(ours);
    expect(oidOf(remote, "main")).toBe(main);
    expect(desk.git(folder, "rev-parse", "--abbrev-ref", "topic@{upstream}")).toBe("origin/topic");
  });
});
