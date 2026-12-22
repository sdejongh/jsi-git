import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
async function open(folder: string, view: string): Promise<App> {
  const started = await App.start(desk);
  app = started;
  await started.click("button", "Open a folder", { part: true });
  await started.fill("Folder", folder);
  await started.click("button", "Open");
  await started.find("tab", folder.split("/").at(-1) as string);
  await started.command(view);
  return started;
}

const read = (...parts: string[]) => readFileSync(join(...parts), "utf8");
const headOf = (folder: string) => desk.git(folder, "rev-parse", "HEAD");
/** Waits until git agrees, for what the screen does not say. */
const until = (on: App, check: () => boolean, what: string) =>
  on.browser.waitUntil(async () => check(), { timeout: 15_000, timeoutMsg: `Never happened: ${what}` });

/** Confirms the form of the dialog: the page behind it can have a button of the same name. */
async function submit(on: App): Promise<void> {
  const button = on.browser.$("//*[@role='dialog']//button[@type='submit']");
  await button.waitForClickable({ timeout: 15_000, timeoutMsg: "No form to confirm" });
  await button.click();
}

describe("worktrees", () => {
  it("opens a branch in its own folder, then says what removing the folder loses", async () => {
    const folder = desk.repository("barn");
    desk.commit(folder, ".gitignore", "*.log\n", "chore: ignore logs");
    desk.git(folder, "branch", "feat/door");
    const ui = await open(folder, "Branches");
    const row = await ui.find("treeitem", "feat/door", { part: true });
    await row.click({ button: "right" });
    await ui.click("menuitem", "Open in a new worktree");
    await ui.find("dialog", "New worktree");
    await ui.screenshot("worktree-new");
    await ui.click("button", "Create and open");
    await ui.find("tab", "barn-feat-door");
    const place = desk.path("projects", "barn-feat-door");
    expect(desk.git(place, "branch", "--show-current")).toBe("feat/door");
    await ui.find("button", "Current branch: feat/door. Switch branch");

    desk.write(join(place, "README.md"), "# changed there\n");
    desk.write(join(place, "handle.txt"), "brass\n");
    desk.write(join(place, "trace.log"), "ignored\n");
    await ui.click("tab", "barn");
    await ui.command("Worktrees");
    await ui.click("option", "barn-feat-door", { part: true });
    await ui.see("1 ignored item");
    await ui.screenshot("worktree-detail");
    await ui.click("button", "Remove");
    await ui.see("Remove barn-feat-door?");
    for (const lost of ["README.md", "handle.txt", "trace.log"]) await ui.see(lost);
    await ui.screenshot("worktree-remove");
    await ui.click("button", "Cancel");
    expect(existsSync(join(place, "trace.log"))).toBe(true);

    await ui.click("button", "Remove");
    await ui.click("button", "Remove the worktree");
    await ui.see("Worktree barn-feat-door removed");
    expect(existsSync(place)).toBe(false);
    expect(desk.git(folder, "worktree", "list").split("\n")).toHaveLength(1);
    expect(desk.git(folder, "branch", "--list", "feat/door")).toBe("feat/door");
    await ui.goneFrom("tab", "barn-feat-door");
  });

  it("moves, locks and forgets one, and adds a removed one again", async () => {
    const folder = desk.repository("shed");
    const place = desk.path("projects", "shed-tools");
    desk.git(folder, "worktree", "add", "--quiet", "-b", "tools", place);
    const ui = await open(folder, "Worktrees");
    await ui.click("option", "shed-tools", { part: true });
    await ui.click("button", "Move");
    const moved = desk.path("projects", "tools é");
    await ui.fill("New folder", moved);
    await submit(ui);
    await ui.see("Worktree moved to");
    expect(existsSync(join(moved, "README.md"))).toBe(true);

    await ui.click("button", "Lock");
    await ui.find("dialog", "Lock tools é");
    await ui.fill("Reason of the lockoptional", "on a disk");
    await submit(ui);
    await ui.see("is locked");
    expect(desk.git(folder, "worktree", "list", "--porcelain")).toContain("locked on a disk");
    await ui.click("button", "Unlock");
    await ui.see("is unlocked");

    // Nothing to lose: no question, and Undo puts it back.
    await ui.click("button", "Remove");
    await ui.see("Worktree tools é removed");
    expect(existsSync(moved)).toBe(false);
    await ui.click("button", "Undo");
    await until(ui, () => existsSync(join(moved, "README.md")), "the worktree is back");
    expect(desk.git(moved, "branch", "--show-current")).toBe("tools");
  });
});

describe("submodules", () => {
  it("adds one from a local repository, updates it and removes it", async () => {
    const folder = desk.repository("house");
    const { remote, publish } = desk.share("bricks");
    const ui = await open(folder, "Submodules");
    await ui.see("A submodule is another repository");
    await ui.click("button", "Add a submodule", { part: true });
    await ui.fill("Address", remote);
    await ui.fill("Folder in the project", "vendor/red bricks");
    await submit(ui);
    // Git refuses this protocol for submodules: the form comes back as it was.
    await ui.find("dialog", "Add a submodule");
    expect(existsSync(join(folder, ".gitmodules"))).toBe(false);
    await ui.screenshot("submodule-refused");
    desk.git(desk.root, "config", "--global", "protocol.file.allow", "always");
    await submit(ui);
    await ui.see("vendor/red bricks added");
    const inside = join(folder, "vendor/red bricks");
    const first = headOf(inside);
    expect(read(folder, ".gitmodules")).toContain(remote);
    desk.git(folder, "commit", "--quiet", "-m", "feat: add bricks");

    const newer = publish("glazed.txt", "blue\n", "feat: glazed bricks");
    // The list has this menu, and so does the submodule beside it.
    await ui.browser.$("(//main//button[@aria-label='More actions'])[1]").click();
    await ui.click("menuitem", "Look for new commits in all");
    await ui.click("treeitem", "vendor/red bricks", { part: true });
    await ui.see("Its branch has a commit that you do not use yet.");
    await ui.screenshot("submodule-behind");
    await ui.click("button", "Get the latest version");
    await ui.see("Submodules are on their latest commits");
    expect(headOf(inside)).toBe(newer);
    await ui.click("button", "Use this commit");
    await ui.see("The project will use this commit");
    expect(desk.git(folder, "ls-files", "--stage", "vendor/red bricks")).toContain(newer);
    desk.git(folder, "commit", "--quiet", "-m", "feat: newer bricks");

    // Going back in history leaves the folder on the newer commit.
    desk.git(folder, "reset", "--quiet", "--hard", "HEAD~1");
    await ui.click("button", "Go back to the recorded commit");
    await ui.see("Submodules are on their recorded commits");
    expect(headOf(inside)).toBe(first);

    desk.write(join(inside, "mortar.txt"), "wet\n");
    const row = await ui.find("treeitem", "vendor/red bricks", { part: true });
    await row.click({ button: "right" });
    await ui.click("menuitem", "Remove from the project", { part: true });
    await ui.see("vendor/red bricks/mortar.txt");
    await ui.screenshot("submodule-remove");
    await ui.click("button", "Remove the submodule");
    await ui.see("vendor/red bricks removed");
    expect(existsSync(inside)).toBe(false);
    expect(desk.git(folder, "diff", "--cached", "--name-status")).toContain("D\tvendor/red bricks");
  });

  it("downloads those of a clone, and opens one in a tab", async () => {
    desk.git(desk.root, "config", "--global", "protocol.file.allow", "always");
    const { remote } = desk.share("tiles");
    const roof = desk.repository("roof");
    desk.git(roof, "submodule", "--quiet", "add", remote, "tiles");
    desk.git(roof, "commit", "--quiet", "-m", "feat: add tiles");
    const folder = desk.path("projects", "roof-clone");
    desk.git(desk.root, "clone", "--quiet", roof, folder);
    const ui = await open(folder, "Submodules");
    await ui.see("1 submodule is not downloaded.");
    await ui.click("button", "Download");
    await ui.see("Submodules are on their recorded commits");
    expect(headOf(join(folder, "tiles"))).toBe(headOf(remote));
    await ui.click("treeitem", "tiles", { part: true });
    await ui.click("button", "Open in a tab");
    await ui.find("tab", "tiles");
  });
});

const execPath = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
const hasSubtree =
  existsSync(join(execPath, "git-subtree")) || spawnSync("git-subtree", ["-h"]).error === undefined;
describe("subtrees", () => {
  it.runIf(hasSubtree)("copies another project, then brings its new commits", async () => {
    const folder = desk.repository("street");
    const { remote, publish } = desk.share("lamps");
    const ui = await open(folder, "Submodules");
    await ui.click("button", "Add a subtree");
    await ui.fill("Address", remote);
    await ui.fill("Folder in the project", "lamps");
    await ui.fill("Branch or tag", "main");
    await submit(ui);
    await ui.see("lamps added");
    expect(existsSync(join(folder, "lamps", "README.md"))).toBe(true);
    publish("led.txt", "white\n", "feat: led");
    await ui.click("treeitem", "lamps", { part: true });
    await ui.click("button", "Update");
    await ui.find("dialog", "Update lamps");
    await submit(ui);
    await ui.see("lamps is up to date");
    expect(read(folder, "lamps", "led.txt")).toBe("white\n");
    await ui.screenshot("subtree");
  });
});

describe("partial content", () => {
  it("shows the effect of leaving a folder out, applies it, and brings every file back", async () => {
    const folder = desk.repository("museum");
    desk.commit(folder, ".gitignore", "cache/\n", "chore: ignore caches");
    desk.commit(folder, "paintings/one.txt", "1\n", "feat: one");
    desk.commit(folder, "statues/big/two.txt", "2\n", "feat: two");
    desk.commit(folder, "statues/three.txt", "3\n", "feat: three");
    desk.write(join(folder, "statues/cache/thumb.bin"), "x");
    const ui = await open(folder, "Partial content");
    await ui.click("checkbox", "statues");
    await ui.see("3 files out of 5 in your folder.");
    await ui.see("statues/cache/");
    await ui.screenshot("sparse-effect");
    expect(existsSync(join(folder, "statues/three.txt"))).toBe(true);
    await ui.click("button", "Apply");
    await ui.see("Delete the ignored files of these folders?");
    await ui.click("button", "Delete them and apply");
    await ui.see("Your folder has only what you chose");
    expect(existsSync(join(folder, "statues"))).toBe(false);
    expect(existsSync(join(folder, "paintings/one.txt"))).toBe(true);
    expect(desk.git(folder, "status", "--porcelain")).toBe("");
    expect(desk.git(folder, "sparse-checkout", "list")).toBe("paintings");

    await ui.click("button", "Bring every file back");
    await ui.see("Every file is back");
    expect(read(folder, "statues/big/two.txt")).toBe("2\n");
    expect(desk.git(folder, "config", "--type=bool", "core.sparseCheckout")).toBe("false");
  });

  it("completes a clone that has only the last commit", async () => {
    const { remote, publish } = desk.share("archive");
    publish("a.txt", "a\n", "feat: a");
    publish("b.txt", "b\n", "feat: b");
    const folder = desk.path("projects", "archive-short");
    desk.git(desk.root, "clone", "--quiet", "--depth=1", `file://${remote}`, folder);
    expect(desk.git(folder, "rev-list", "--count", "HEAD")).toBe("1");
    const ui = await open(folder, "Changes");
    await ui.click("button", "Get them");
    await ui.see("The history is cut short");
    await ui.screenshot("shallow");
    await ui.click("button", "Download the history");
    await ui.see("Older commits downloaded");
    expect(desk.git(folder, "rev-list", "--count", "HEAD")).toBe("3");
    await ui.see("Nothing was left on the server");
  });
});

const [major = 0, minor = 0] = (
  /\d+\.\d+/.exec(execFileSync("git", ["--version"], { encoding: "utf8" }))?.[0] ?? ""
)
  .split(".")
  .map(Number);
describe("a clone without the old files", () => {
  it.runIf(major > 2 || minor >= 49)("gets them all", async () => {
    const { remote, publish } = desk.share("films");
    desk.git(remote, "config", "uploadpack.allowFilter", "true");
    publish("reel.txt", "first cut\n", "feat: a reel");
    publish("reel.txt", "final cut\n", "feat: a better reel");
    const folder = desk.path("projects", "films-light");
    desk.git(desk.root, "clone", "--quiet", "--filter=blob:none", `file://${remote}`, folder);
    const missing = () =>
      desk.git(folder, "rev-list", "--objects", "--all", "--missing=print").match(/^\?/gm)?.length ?? 0;
    expect(missing()).toBe(1);
    const ui = await open(folder, "Partial content");
    await ui.click("tab", "Left on the server");
    await ui.see("Files left on origin");
    await ui.screenshot("backfill");
    await ui.click("button", "Download the files");
    await ui.see("Missing files downloaded");
    expect(missing()).toBe(0);
  });
});

describe("bundles", () => {
  it("puts history in a file, clones it, and brings what is new to another repository", async () => {
    const folder = desk.repository("letters");
    const copy = desk.path("projects", "copy");
    desk.git(desk.root, "clone", "--quiet", folder, copy);
    desk.git(folder, "switch", "--quiet", "--create", "feat/stamps");
    const stamps = desk.commit(folder, "stamps.txt", "red\n", "feat: stamps");
    const ui = await open(folder, "Bundles");
    const file = desk.path("letters é.bundle");
    await ui.fill("File", file);
    await ui.screenshot("bundle-create");
    await ui.click("button", "Create the bundle");
    await ui.see("letters é.bundle is ready");
    expect(desk.git(folder, "bundle", "list-heads", file)).toContain(`${stamps} refs/heads/feat/stamps`);
    // A second time, the file is in the way.
    await ui.click("button", "Create the bundle");
    await ui.see("Replace letters é.bundle?");
    await ui.click("button", "Cancel");

    await ui.click("tab", "Read");
    await ui.fill("File", file);
    await ui.click("button", "Read it");
    await ui.see("The bundle is valid, and has the whole history.");
    await ui.click("button", "Clone in a new folder");
    const clone = desk.path("projects", "from bundle");
    await ui.fill("Folder", clone);
    await ui.click("button", "Clone");
    await ui.find("tab", "from bundle");
    expect(headOf(clone)).toBe(stamps);
    expect(readdirSync(clone).sort()).toEqual([".git", "README.md", "stamps.txt"]);
  });

  it("brings the branches of a file under free names", async () => {
    const folder = desk.repository("inbox");
    const other = desk.path("projects", "outbox");
    desk.git(desk.root, "clone", "--quiet", folder, other);
    const theirs = desk.commit(other, "a.txt", "a\n", "feat: a");
    const file = desk.path("news.bundle");
    desk.git(other, "bundle", "create", "--quiet", file, "main", "^origin/main");
    const before = headOf(folder);
    const ui = await open(folder, "Bundles");
    await ui.click("tab", "Read");
    await ui.fill("File", file);
    await ui.click("button", "Read it");
    await ui.see("It builds on commits that you have.");
    await ui.screenshot("bundle-read");
    await ui.click("button", "Bring them here");
    await ui.see("1 branch or tag brought from the bundle");
    expect(desk.git(folder, "rev-parse", "bundle/main")).toBe(theirs);
    expect(headOf(folder)).toBe(before);
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(desk.git(folder, "branch", "--list", "bundle/main")).toBe("");
  });
});

const hasLfs = spawnSync("git", ["lfs", "version"]).status === 0;
describe("large files", () => {
  it.runIf(!hasLfs)("says that git-lfs is missing", async () => {
    const ui = await open(desk.repository("studio"), "Large files");
    await ui.see("Git LFS is not installed");
  });

  it.runIf(hasLfs)("sets it up, chooses files, and moves those already committed", async () => {
    const folder = desk.repository("studio");
    desk.commit(folder, "old.zip", "a big file\n".repeat(50), "feat: an archive");
    const before = headOf(folder);
    const ui = await open(folder, "Large files");
    await ui.see("Git LFS is installed, but git does not use it yet.");
    await ui.screenshot("lfs-not-ready");
    await ui.click("button", "Set up");
    await ui.see("Git LFS is set up");
    expect(desk.git(folder, "config", "--global", "filter.lfs.required")).toBe("true");
    await ui.click("button", "Choose files");
    await ui.fill("Files", "*.psd");
    await ui.click("button", "Keep them with LFS");
    await ui.see("*.psd is kept with Git LFS");
    expect(read(folder, ".gitattributes")).toContain("*.psd filter=lfs");
    desk.git(folder, "add", ".gitattributes");
    desk.commit(folder, "art/cover.psd", "pixels\n", "feat: a cover");
    await ui.click("tab", "Files");
    await ui.find("option", "art/cover.psd", { part: true });
    await ui.screenshot("lfs-files");

    await ui.click("tab", "Files already committed");
    await ui.click("button", "Look for large files");
    await ui.see("*.zip");
    await ui.fill("Files", "*.zip");
    await ui.screenshot("lfs-migrate");
    const last = headOf(folder);
    await ui.click("button", "Replace the commits");
    await ui.see("Commits replaced");
    expect(headOf(folder)).not.toBe(last);
    expect(desk.git(folder, "lfs", "ls-files", "--name-only").split("\n").sort()).toEqual([
      "art/cover.psd",
      "old.zip",
    ]);
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(headOf(folder)).toBe(last);
    expect(desk.git(folder, "merge-base", before, last)).toBe(before);
  });
});
