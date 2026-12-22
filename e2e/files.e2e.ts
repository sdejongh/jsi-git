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

const read = (...parts: string[]) => readFileSync(join(...parts), "utf8");
const branchOf = (folder: string) => desk.git(folder, "branch", "--show-current");

/** Chooses the version shown, by typing anything git understands. */
async function showVersion(on: App, revision: string): Promise<void> {
  await on.click("button", "Version shown:", { part: true });
  const search = on.browser.$("//input[@role='combobox']");
  await search.waitForDisplayed({ timeout: 15_000 });
  await search.setValue(revision);
  await on.click("option", `Use “${revision}”`);
}

/** Clicks a line of code, or of a list, by its text. */
async function clickText(on: App, text: string): Promise<void> {
  const element = on.browser.$(`(//main//*[normalize-space(text())="${text}"])[last()]`);
  await element.waitForClickable({ timeout: 15_000, timeoutMsg: `No "${text}" to click` });
  await element.click();
}

/** Clicks the last button of this name that is shown: banners and hidden narrow variants share names. */
async function clickLast(on: App, name: string): Promise<void> {
  const xpath = `//button[normalize-space(.)="${name}" or @aria-label="${name}"]`;
  await on.browser.waitUntil(
    async () => {
      let shown: WebdriverIO.Element | undefined;
      for (const button of await on.browser.$$(xpath).getElements()) {
        if ((await button.isDisplayed()) && (await button.isEnabled())) shown = button;
      }
      await shown?.click();
      return shown !== undefined;
    },
    { timeout: 15_000, timeoutMsg: `No button "${name}"` },
  );
}

/** A project whose names have spaces and accents, with two versions of a recipe. */
function kitchen() {
  const folder = desk.repository("cuisine d'été");
  const recipe = "recettes françaises/crème brûlée.txt";
  const first = desk.commit(folder, recipe, "sugar: 100 g\ncream: 50 cl\n", "feat: write the recipe");
  desk.commit(folder, recipe, "sugar: 80 g\ncream: 50 cl\n", "fix: less sugar");
  return { folder, recipe, first };
}

describe("files", () => {
  it("shows an older version of a file, restores it, and undoes that", async () => {
    const { folder, recipe, first } = kitchen();
    const ui = await open(folder, "Files");
    await ui.click("treeitem", "recettes françaises", { part: true });
    await ui.browser.keys("ArrowRight");
    await ui.click("treeitem", "crème brûlée.txt", { part: true });
    await ui.see("sugar: 80 g");
    await ui.screenshot("files-worktree");

    await showVersion(ui, first);
    await ui.see("sugar: 100 g");
    await ui.screenshot("files-older");
    await ui.more();
    await ui.click("menuitem", "Restore this version…");
    await ui.find("button", "Restore the file");
    await ui.click("button", "Restore the file");
    await ui.see("restored from");
    expect(read(folder, recipe)).toBe("sugar: 100 g\ncream: 50 cl\n");
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(read(folder, recipe)).toBe("sugar: 80 g\ncream: 50 cl\n");
    expect(desk.git(folder, "status", "--porcelain")).toBe("");
  });

  it("lists what is only on disk, finds it by name, and saves an old version elsewhere", async () => {
    const { folder, first } = kitchen();
    desk.write(join(folder, "brouillons à trier", "idée n°1.txt"), "une idée\n");
    const ui = await open(folder, "Files");
    await ui.click("treeitem", "brouillons à trier", { part: true });
    await ui.browser.keys("ArrowRight");
    await ui.find("treeitem", "idée n°1.txt", { part: true });

    await ui.fill("Filter by name", "brûlée");
    await ui.see("1 file found.");
    await ui.click("option", "crème brûlée.txt", { part: true });
    await ui.see("sugar: 80 g");

    await showVersion(ui, first);
    await ui.see("sugar: 100 g");
    await ui.more();
    await ui.click("menuitem", "Save this version as…");
    const saved = desk.path("sauvegarde de l'été.txt");
    await ui.fill("Save to", saved);
    await ui.click("button", "Save the file");
    await ui.see("File saved");
    expect(read(saved)).toBe("sugar: 100 g\ncream: 50 cl\n");
    expect(desk.git(folder, "status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  it("says who changed a line, and goes back to before that change", async () => {
    const { folder } = kitchen();
    const ui = await open(folder, "Files");
    await ui.click("treeitem", "recettes françaises", { part: true });
    await ui.browser.keys("ArrowRight");
    await ui.click("treeitem", "crème brûlée.txt", { part: true });
    await clickLast(ui, "Blame");
    await ui.see("fix: less sugar");
    await clickText(ui, "sugar: 80 g");
    await ui.see("Why line 1 is like this");
    await ui.screenshot("blame");
    await ui.click("button", "Blame before this change");
    await ui.see("sugar: 100 g");
    await ui.see("1 step back");
    await ui.screenshot("blame-before");
  });
});

describe("search", () => {
  it("finds a text in the files and opens the result, at the right version", async () => {
    const { folder, first } = kitchen();
    const ui = await open(folder, "Search");
    await ui.fill("Text to find", "sugar");
    await ui.browser.keys("Enter");
    await ui.see("1 matching line in 1 file.");
    await ui.screenshot("search");
    await ui.click("option", "sugar: 80 g", { part: true });
    await ui.browser.keys("Enter");
    await ui.find("button", "Version shown: Working tree");
    await ui.see("cream: 50 cl");

    await ui.click("button", "Search");
    await ui.click("combobox", "Look in");
    await ui.click("option", "A commit or branch");
    await ui.click("button", "Version searched:", { part: true });
    const search = ui.browser.$("//input[@role='combobox' and not(@aria-label='Look in')][last()]");
    await search.setValue(first);
    await ui.click("option", `Use “${first}”`);
    await ui.fill("Text to find", "100");
    await ui.browser.keys("Enter");
    await ui.see("1 matching line in 1 file.");
    await ui.click("option", "sugar: 100 g", { part: true });
    await ui.browser.keys("Enter");
    await ui.find("button", `Version shown: ${first.slice(0, 8)}`);
  });
});

describe("bisect", () => {
  it("finds the culprit, then brings back the branch and the changes not committed", async () => {
    const folder = desk.repository("jardin d'hiver");
    const file = "état du jardin.txt";
    desk.commit(folder, file, "healthy 1\n", "feat: plant");
    desk.git(folder, "tag", "v1.0");
    desk.commit(folder, file, "healthy 2\n", "feat: water");
    desk.commit(folder, file, "healthy 3\n", "feat: prune");
    const culprit = desk.commit(folder, file, "sick 4\n", "feat: new soil");
    desk.commit(folder, file, "sick 5\n", "feat: more soil");
    desk.commit(folder, file, "sick 6\n", "feat: label");
    desk.write(join(folder, "README.md"), "# notes not committed\n");

    const ui = await open(folder);
    await ui.command("Find the commit that introduced a problem");
    await ui.fill("Working version", "v1.0");
    await ui.click("option", "v1.0", { part: true });
    await ui.screenshot("bisect-start");
    await ui.click("button", "Start searching");
    await ui.see("Your uncommitted changes are set aside");
    expect(read(folder, "README.md")).toBe("# jardin d'hiver\n");
    await ui.see("commits still suspected");
    await ui.screenshot("bisect-testing");

    const found = "The problem appeared with this commit";
    const isFound = async () => (await ui.browser.$("//main").getText()).includes(found);
    for (let tries = 0; !(await isFound()); tries++) {
      expect(tries).toBeLessThan(6);
      const tested = desk.git(folder, "rev-parse", "HEAD");
      const isBroken = read(folder, file).startsWith("sick");
      await clickLast(ui, isBroken ? "It is broken" : "It works");
      await ui.browser.waitUntil(
        async () => (await isFound()) || desk.git(folder, "rev-parse", "HEAD") !== tested,
        { timeout: 15_000, timeoutMsg: "The search did not move on" },
      );
    }
    expect(desk.git(folder, "rev-parse", "refs/bisect/bad")).toBe(culprit);
    await ui.see("feat: new soil");
    await ui.screenshot("bisect-found");

    await ui.click("button", "Go back to where I was");
    await ui.see("Your uncommitted changes are back");
    expect(branchOf(folder)).toBe("main");
    expect(read(folder, "README.md")).toBe("# notes not committed\n");
    expect(read(folder, file)).toBe("sick 6\n");
    expect(desk.git(folder, "stash", "list")).toBe("");
    expect(existsSync(join(folder, ".git", "BISECT_LOG"))).toBe(false);
  });

  it("lets a command answer, once it has been accepted", async () => {
    const folder = desk.repository("verger");
    desk.commit(folder, "fruit.txt", "ripe 1\n", "feat: plant");
    desk.git(folder, "tag", "v1.0");
    desk.commit(folder, "fruit.txt", "ripe 2\n", "feat: water");
    const culprit = desk.commit(folder, "fruit.txt", "rotten 3\n", "feat: forget to pick");
    desk.commit(folder, "fruit.txt", "rotten 4\n", "feat: wait");

    const ui = await open(folder);
    await ui.command("Find the commit that introduced a problem");
    await ui.fill("Working version", "v1.0");
    await ui.click("option", "v1.0", { part: true });
    await ui.click("button", "Start searching");
    await ui.click("button", "Let a command answer");
    await ui.fill("Command that tests a version", "grep -q ripe fruit.txt");
    await ui.click("button", "Run automatically…");
    await ui.tick("I trust this command");
    await ui.click("button", "Run the command");
    await ui.see("The problem appeared with this commit");
    expect(desk.git(folder, "rev-parse", "refs/bisect/bad")).toBe(culprit);
    await ui.click("button", "Go back to where I was");
    await ui.find("button", "Start searching");
    expect(branchOf(folder)).toBe("main");
  });
});
