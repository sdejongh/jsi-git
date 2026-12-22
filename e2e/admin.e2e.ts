/** The screens of the tools: settings, hooks, maintenance, notes, objects and exchanges. */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync } from "node:fs";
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

/** Null when git finds nothing. */
const ask = (folder: string, ...args: string[]) => {
  try {
    return desk.git(folder, ...args);
  } catch {
    return null;
  }
};
/** Changes a tracked file, and makes a commit of it in the application. */
async function commitIn(ui: App, folder: string, content: string, summary: string): Promise<void> {
  desk.write(join(folder, "README.md"), content);
  await ui.click("button", "Changes", { part: true });
  await ui.see("README.md");
  await ui.fill("Summary", summary);
  await ui.click("button", "Commit everything", { part: true });
}

describe("settings", () => {
  it("gives one repository another address, which its next commit uses", async () => {
    const folder = desk.repository("garden");
    const ui = await open(folder);
    await ui.command("Open the settings of git");
    await ui.find("heading", "Who you are");
    await ui.fill("Your e-mail address", "robin@work.example");
    await ui.click("button", "Save: Your e-mail address");
    await ui.see("Saved: Your e-mail address");
    expect(ask(folder, "config", "--local", "user.email")).toBe("robin@work.example");
    // The one of the user is still there.
    expect(ask(folder, "config", "--global", "user.email")).toBe("robin@example.org");

    await commitIn(ui, folder, "# garden\n\nRoses\n", "docs: name the roses");
    await ui.see("Committed: docs: name the roses");
    expect(desk.git(folder, "log", "-1", "--format=%an <%ae>")).toBe("Robin Mercier <robin@work.example>");
  });

  it("adds an alias in the full editor, and takes it back", async () => {
    const folder = desk.repository("hill");
    const ui = await open(folder);
    await ui.command("Edit all the settings of git");
    await ui.click("button", "Add");
    await ui.fill("Name", "alias.last");
    await ui.fill("Value", "log -1 --format=%s");
    await ui.browser.$("//*[@role='dialog']//button[@type='submit']").click();
    await ui.see("Saved: alias.last");
    expect(desk.git(folder, "last")).toBe("docs: describe the project");
    expect(ask(folder, "config", "--local", "alias.last")).toBe("log -1 --format=%s");
    await ui.click("option", "alias.last", { part: true });
    await ui.find("heading", "alias.last");
    await ui.click("button", "Undo");
    await ui.see("The previous settings are back");
    expect(ask(folder, "config", "alias.last")).toBeNull();
  });
});

describe("hooks", () => {
  it("creates one from the example of git, which then stops a commit until it is off", async () => {
    const folder = desk.repository("workshop");
    const ui = await open(folder);
    const before = desk.git(folder, "rev-parse", "HEAD");
    await ui.command("Edit the hooks of the repository");
    await ui.click("option", "Before a commit", { part: true });
    await ui.see("Nothing runs yet. This is the example that comes with git");
    await ui.click("button", "Create and turn on");
    await ui.see("Hook pre-commit created");
    const hook = join(folder, ".git/hooks/pre-commit");
    expect(readFileSync(hook, "utf8")).toBe(readFileSync(`${hook}.sample`, "utf8"));
    expect(statSync(hook).mode & 0o111).not.toBe(0);

    // The example refuses spaces at the end of a line.
    await commitIn(ui, folder, "# workshop  \n", "docs: careless");
    await ui.see("A check of the repository refused the commit");
    await ui.see("trailing whitespace");
    expect(desk.git(folder, "rev-parse", "HEAD")).toBe(before);

    await ui.command("Edit the hooks of the repository");
    await ui.click("option", "Before a commit", { part: true });
    await ui.browser.$("//*[@role='switch']").click();
    await ui.see("Git no longer runs pre-commit");
    await ui.click("button", "Changes", { part: true });
    await ui.click("button", "Commit everything", { part: true });
    await ui.see("Committed: docs: careless");
    expect(desk.git(folder, "log", "-1", "--format=%s")).toBe("docs: careless");
  });
});

describe("maintenance", () => {
  it("cleans up without losing a commit that nothing leads to", async () => {
    const folder = desk.repository("attic");
    const lost = desk.commit(folder, "old.txt", "old\n", "feat: dropped");
    desk.git(folder, "reset", "--quiet", "--hard", "HEAD~1");
    desk.git(folder, "reflog", "expire", "--expire=now", "--all");
    const ui = await open(folder);
    await ui.command("Clean up the repository");
    await ui.see("Clean: ");
    expect(desk.git(folder, "count-objects", "-v")).toMatch(/^packs: [12]$/m);
    expect(desk.git(folder, "cat-file", "-t", lost)).toBe("commit");

    // Deleting it is another decision, which says what it finds.
    await ui.command("Maintenance, step by step");
    await ui.click("tab", "Overview");
    await ui.click("button", "See what is unused…");
    await ui.see("Among them, 1 commit.");
    await ui.browser.$("//*[@role='dialog']//*[@role='combobox']").click();
    await ui.click("option", "Any time, even just now");
    await ui.tick("I understand that this cannot be undone");
    await ui.click("button", "Delete for good");
    await ui.see("What nothing used has been deleted");
    expect(ask(folder, "cat-file", "-t", lost)).toBeNull();
    expect(desk.git(folder, "fsck")).toBe("");
  });
});

describe("notes", () => {
  it("adds one, shows it with its commit, and undoes it", async () => {
    const folder = desk.repository("orchard");
    const ui = await open(folder, "History");
    const row = await ui.find("option", "docs: describe the project", { part: true });
    await row.click({ button: "right" });
    await ui.click("menuitem", "Write a note…");
    await ui.fill("Text", "Checked by hand: été, 100 %");
    await ui.click("button", "Save");
    await ui.see("Note added");
    expect(desk.git(folder, "notes", "show", "HEAD")).toBe("Checked by hand: été, 100 %");
    await ui.click("option", "docs: describe the project", { part: true });
    await ui.browser.$("//section[@aria-label='Note']").waitForDisplayed({ timeout: 15_000 });
    await ui.see("Checked by hand: été, 100 %");
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(ask(folder, "notes", "show", "HEAD")).toBeNull();
  });
});

describe("objects and references", () => {
  it("goes from a commit to its folder and to a file", async () => {
    const folder = desk.repository("library");
    desk.commit(folder, "livres/été.txt", "Un livre\n", "feat: one book");
    const ui = await open(folder);
    await ui.command("Look inside an object of git");
    await ui.see(desk.git(folder, "rev-parse", "HEAD"));
    await ui.click("button", desk.git(folder, "rev-parse", "HEAD^{tree}"));
    await ui.click("button", "livres");
    await ui.click("button", "été.txt");
    await ui.see("Un livre");
    await ui.see(desk.git(folder, "rev-parse", "HEAD:livres/été.txt"));
    await ui.fill("Object to show", "HEAD~1:README.md");
    await ui.click("button", "Show");
    await ui.see("# library");
    await ui.click("button", "Previous object");
    await ui.see("Un livre");
  });

  it("joins two histories, and takes it back", async () => {
    const folder = desk.repository("archive");
    const old = desk.git(folder, "rev-parse", "HEAD");
    desk.git(folder, "switch", "--quiet", "--orphan", "new");
    const first = desk.commit(folder, "a.txt", "a\n", "feat: new start");
    const ui = await open(folder);
    await ui.command("Replace objects and join histories");
    await ui.click("button", "Change the parents of a commit…");
    await ui.fill("Commit", "new");
    await ui.fill("Parent 1", old);
    await ui.click("button", "Change the parents");
    await ui.see("The commit has its new parents");
    expect(desk.git(folder, "log", "--format=%s")).toBe("feat: new start\ndocs: describe the project");
    expect(desk.git(folder, "rev-parse", "HEAD")).toBe(first);
    await ui.click("button", `Go back to the original of ${first.slice(0, 8)}`);
    await ui.see("The original object is back");
    expect(desk.git(folder, "log", "--format=%s")).toBe("feat: new start");
  });

  it("makes a reference, and undoes it", async () => {
    const folder = desk.repository("shelf");
    const ui = await open(folder);
    await ui.command("Edit the references of git");
    await ui.click("button", "New");
    await ui.click("menuitem", "New reference");
    await ui.fill("Full name", "refs/archive/2024");
    await ui.fill("Object", "main");
    await ui.click("button", "Create");
    await ui.see("refs/archive/2024 created");
    const oid = desk.git(folder, "rev-parse", "HEAD");
    expect(ask(folder, "rev-parse", "--verify", "refs/archive/2024")).toBe(oid);
    await ui.click("button", "Undo");
    await ui.see("Undone");
    expect(ask(folder, "rev-parse", "--verify", "refs/archive/2024")).toBeNull();
  });
});

describe("exchanges", () => {
  it("exports the history to a file, and imports it into another repository", async () => {
    const folder = desk.repository("museum");
    desk.commit(folder, "œuvre.txt", "bleu\n", "feat: une œuvre");
    desk.git(folder, "tag", "v1");
    const file = desk.path("museum export.txt");
    const ui = await open(folder);
    await ui.command("Import, export and share a repository");
    await ui.fill("File to write", file);
    await ui.click("button", "Export");
    await ui.see(`The history is in ${file}`);
    const copy = desk.path("copy");
    mkdirSync(copy);
    desk.git(copy, "init", "--quiet", "--bare");
    execFileSync("git", ["fast-import", "--quiet"], { cwd: copy, env: desk.env, input: readFileSync(file) });
    expect(desk.git(copy, "rev-parse", "main", "v1")).toBe(desk.git(folder, "rev-parse", "main", "v1"));

    // The same file, in this repository after a tag is gone.
    desk.git(folder, "tag", "--delete", "v1");
    await ui.fill("File to read", file);
    await ui.click("button", "Import");
    await ui.see("The history is imported");
    expect(desk.git(folder, "rev-parse", "v1")).toBe(desk.git(folder, "rev-parse", "main"));
  });
});
