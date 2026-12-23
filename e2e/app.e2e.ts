import { once } from "node:events";
import { appendFileSync, chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App, Desk } from "./app";
import { serveGit } from "./server";

let desk: Desk;
let app: App;

beforeEach(async () => {
  desk = new Desk();
});

afterEach(async ({ task }) => {
  if (app) {
    if (task.result?.state === "fail") await app.screenshot(`failed-${task.name}`).catch(() => {});
    await app.stop();
  }
  desk.remove();
});

const start = async () => {
  app = await App.start(desk);
};

/** Opens a repository from the welcome screen, as on a first day. */
async function open(folder: string): Promise<void> {
  await start();
  await app.openFolder(folder);
}

const headOf = (folder: string) => desk.git(folder, "rev-parse", "HEAD");
const branchOf = (folder: string) => desk.git(folder, "branch", "--show-current");

describe("first start", () => {
  it("welcomes, then opens a repository in a tab", async () => {
    const folder = desk.repository("été à Liège");
    await start();
    await app.find("heading", "Welcome to JSI Git");
    await app.click("button", "Open a folder", { part: true });
    await app.fill("Folder", folder);
    await app.click("button", "Open");
    await app.trust("été à Liège");
    await app.find("tab", "été à Liège");
    await app.find("button", "Current branch: main. Switch branch");
    await app.see("All your work is saved");
  });

  it("does not offer the tools still being checked", async () => {
    desk.remove();
    desk = new Desk({ frozenTools: false });
    await open(desk.repository("quince"));
    await app.find("button", "Pull requests");
    await app.goneFrom("button", "Issues");
    await app.click("button", "Tools");
    const titles = () =>
      app.browser.execute(() =>
        [...document.querySelectorAll("[role=dialog] li > button > span > span:first-child")].map(
          (title) => title.textContent,
        ),
      );
    await app.browser.waitUntil(async () => (await titles()).includes("Worktrees"), {
      timeout: 15_000,
      timeoutMsg: "The list of tools did not open",
    });
    const hidden = [
      "Builds",
      "Releases",
      "Partial content",
      "Notes",
      "Bundles",
      "Objects and references",
      "Import, export and share",
    ];
    expect((await titles()).filter((title) => hidden.includes(title as string))).toEqual([]);
    await app.screenshot("tools-while-frozen");
  });

  it("finds the repositories of a folder", async () => {
    desk.repository("alpha");
    desk.repository("beta");
    await start();
    await app.click("button", "Open a folder", { part: true });
    await app.fill("Folder", desk.path("projects"));
    await app.browser.$("//label[contains(., 'subfolders')]").click();
    await app.see("2 repositories found");
    await app.click("button", "Add 2 repositories");
    await app.see("2 repositories added");
    await app.see("alpha");
    await app.see("beta");
  });

  it("explains a folder that is not a repository", async () => {
    await start();
    await app.click("button", "Open a folder", { part: true });
    await app.fill("Folder", desk.home);
    await app.click("button", "Open");
    await app.see("This folder is not a git repository");
  });

  it("creates a repository", async () => {
    await start();
    await app.click("button", "Create", { part: true });
    await app.fill("Name", "nouveau projet");
    await app.fill("Where to put it", desk.path("home"));
    await app.click("button", "Create");
    await app.find("tab", "nouveau projet");
    expect(existsSync(join(desk.home, "nouveau projet", ".git"))).toBe(true);
  });
});

describe("a repository received from someone", () => {
  it("runs nothing before it is trusted, and asks only once", async () => {
    const folder = desk.repository("received");
    const mark = desk.path("it-ran");
    const program = desk.path("watch.sh");
    writeFileSync(program, `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
    writeFileSync(join(folder, ".git/hooks/post-checkout"), "#!/bin/sh\n", { mode: 0o755 });
    // As text and last: git would run the program for the test itself.
    appendFileSync(join(folder, ".git/config"), `[core]\n\tfsmonitor = "${program}"\n`);

    await start();
    await app.click("button", "Open a folder", { part: true });
    await app.fill("Folder", folder);
    await app.click("button", "Open");
    await app.find("alertdialog", "Do you trust received?");
    await app.see("post-checkout");
    await app.see(program);
    await app.screenshot("trust");
    await app.click("button", "Do not open");
    await app.goneFrom("tab", "received");
    await app.see("Not trusted yet");
    // Longer than the watcher waits.
    await app.browser.pause(4_000);
    expect(existsSync(mark)).toBe(false);

    await app.click("button", "received", { part: true });
    await app.trust("received");
    await app.find("button", "Current branch: main. Switch branch");
    await expect.poll(() => existsSync(mark), { timeout: 10_000 }).toBe(true);
    await app.stop();

    await start();
    await app.find("tab", "received");
    await app.find("button", "Current branch: main. Switch branch");
    await app.goneFrom("alertdialog", "Do you trust received?");
  });
});

describe("an open repository", () => {
  it("shows changes made on the disk", async () => {
    const folder = desk.repository("notes");
    await open(folder);
    await app.see("All your work is saved");
    desk.write(join(folder, "idées.md"), "Tout de suite\n");
    await app.see("idées.md");
    desk.write(join(folder, "README.md"), "# notes\n\nChanged in an editor\n");
    await app.click("treeitem", "README.md", { part: true });
    await app.see("Changed in an editor");
  });

  it("shows the history, and commits made elsewhere", async () => {
    const folder = desk.repository("journal");
    desk.commit(folder, "a.txt", "a\n", "feat: add the first page");
    await open(folder);
    await app.click("button", "History");
    await app.click("option", "feat: add the first page", { part: true });
    await app.find("heading", "feat: add the first page");
    await app.see("a.txt");
    desk.commit(folder, "b.txt", "b\n", "feat: add the second page");
    await app.find("option", "feat: add the second page", { part: true });
  });

  it("switches branch, and offers a way when changes are in the way", async () => {
    const folder = desk.repository("branches");
    desk.git(folder, "switch", "--quiet", "--create", "feat/menu");
    desk.commit(folder, "README.md", "# branches\n\nWith a menu\n", "feat: add a menu");
    desk.git(folder, "switch", "--quiet", "main");
    await open(folder);
    const choose = async (from: string, to: string) => {
      await app.click("button", `Current branch: ${from}. Switch branch`);
      await app.click("option", to, { part: true });
    };
    await choose("main", "feat/menu");
    await app.see("Now on feat/menu");
    expect(branchOf(folder)).toBe("feat/menu");
    await choose("feat/menu", "main");
    await app.find("button", "Current branch: main. Switch branch");

    desk.write(join(folder, "README.md"), "# branches\n\nNot finished\n");
    await app.see("README.md");
    await choose("main", "feat/menu");
    await app.see("Your changes are in the way of feat/menu");
    expect(branchOf(folder)).toBe("main");
    await app.click("button", "Put them in a stash", { part: true });
    await app.see("Your changes are in a stash.");
    expect(branchOf(folder)).toBe("feat/menu");
    expect(desk.git(folder, "stash", "list")).not.toBe("");
  });
});

describe("a commit", () => {
  it("takes the chosen files, then one line, and can be undone", async () => {
    const folder = desk.repository("daily");
    const list = join(folder, "liste d’achats.txt");
    const first = desk.commit(folder, "liste d’achats.txt", "one\ntwo\nthree\n", "docs: a list");
    await open(folder);
    desk.write(join(folder, "new.txt"), "new\n");
    desk.write(list, "zero\none\ntwo\nthree\nfour\n");

    await app.click("checkbox", "Include new.txt");
    await app.find("checkbox", "Remove new.txt from the commit");
    expect(desk.git(folder, "diff", "--cached", "--name-only")).toBe("new.txt");
    await app.click("checkbox", "Remove new.txt from the commit");
    await app.find("checkbox", "Include new.txt");
    expect(desk.git(folder, "diff", "--cached", "--name-only")).toBe("");

    await app.click("treeitem", "liste d’achats.txt", { part: true });
    await app.browser.$("//*[@role='grid']").click();
    // The block, then its first line.
    await app.browser.keys("n");
    await app.browser.keys("ArrowDown");
    await app.browser.keys("Space");
    await app.click("button", "Stage 1 line");
    await app.see("see the staged part");
    expect(desk.git(folder, "show", ":liste d’achats.txt")).toBe("zero\none\ntwo\nthree");

    await app.fill("Summary", "docs: start from zero");
    await app.click("button", "Commit 1 file", { part: true });
    await app.see("Committed: docs: start from zero");
    expect(desk.git(folder, "log", "-1", "--format=%s %P")).toBe(`docs: start from zero ${first}`);
    expect(desk.git(folder, "show", "HEAD:liste d’achats.txt")).toBe("zero\none\ntwo\nthree");
    expect(readFileSync(list, "utf8")).toBe("zero\none\ntwo\nthree\nfour\n");

    await app.click("button", "Undo: Commit", { part: true });
    await app.see("Undone");
    expect(headOf(folder)).toBe(first);
    // Everything is as it was before the commit.
    expect(desk.git(folder, "show", ":liste d’achats.txt")).toBe("zero\none\ntwo\nthree");
    expect(readFileSync(list, "utf8")).toBe("zero\none\ntwo\nthree\nfour\n");
    await app.find("button", "Commit 1 file", { part: true });
    // The message is back, to correct it.
    const summary = app.browser.$("#commit-summary");
    await expect.poll(() => summary.getValue()).toBe("docs: start from zero");
    await app.click("button", "Redo: Commit", { part: true });
    await app.see("Redone");
    await expect.poll(() => summary.getValue()).toBe("");
    expect(desk.git(folder, "log", "-1", "--format=%s")).toBe("docs: start from zero");
  });

  it("warns before undoing a commit that is on the remote", async () => {
    const { folder, remote } = desk.share("public");
    await open(folder);
    desk.write(join(folder, "README.md"), "# public\n\nMore\n");
    await app.fill("Summary", "docs: say more");
    await app.click("button", "Commit everything", { part: true });
    await app.find("button", "Undo");
    const ours = headOf(folder);
    await app.clickAbove("Push 1 commit");
    await app.see("1 commit pushed");
    await app.goneFrom("button", "Undo");
    expect(desk.git(remote, "rev-parse", "main")).toBe(ours);

    await app.click("button", "Undo: Commit");
    await app.see("Already on origin/main");
    await app.click("button", "Cancel");
    expect(headOf(folder)).toBe(ours);
    await app.click("button", "Undo: Commit");
    await app.click("button", "Undo here anyway");
    await app.see("Undone");
    expect(headOf(folder)).not.toBe(ours);
    expect(desk.git(remote, "rev-parse", "main")).toBe(ours);
  });
});

describe("with a remote", () => {
  it("fetches, pulls and pushes", async () => {
    const { folder, remote, publish } = desk.share("shared");
    await open(folder);
    const theirs = publish("theirs.txt", "theirs\n", "feat: from a colleague");
    await app.clickAbove("Fetch");
    await app.see("1 reference updated");
    await app.clickAbove("Pull 1 commit");
    await app.see("1 commit pulled");
    expect(headOf(folder)).toBe(theirs);
    const ours = desk.commit(folder, "ours.txt", "ours\n", "feat: from here");
    await app.clickAbove("Push 1 commit");
    await app.see("1 commit pushed");
    expect(desk.git(remote, "rev-parse", "main")).toBe(ours);
  });

  it("explains a refused push, asks how to combine, and undoes the pull", async () => {
    const { folder, remote, publish } = desk.share("diverged");
    await open(folder);
    const ours = desk.commit(folder, "ours.txt", "ours\n", "feat: from here");
    await app.see("Push 1 commit");
    publish("theirs.txt", "theirs\n", "feat: from a colleague");
    await app.clickAbove("Push 1 commit");
    await app.see("The remote has commits you don’t have");
    await app.click("button", "Pull, then push");
    await app.see("How should main be brought together?");
    await app.click("button", "Merge", { part: true });
    await app.see("2 commits pushed");
    const merged = headOf(folder);
    expect(desk.git(remote, "rev-parse", "main")).toBe(merged);
    expect(desk.git(folder, "rev-list", "--parents", "-n1", "HEAD").split(" ")).toHaveLength(3);

    await app.click("button", "Undo: Pull");
    await app.see("Undone");
    expect(headOf(folder)).toBe(ours);
    await app.click("button", "Redo: Pull");
    await app.see("Redone");
    expect(headOf(folder)).toBe(merged);
  });

  it("publishes a branch that has no remote yet", async () => {
    const folder = desk.repository("solo");
    const remote = desk.path("server", "solo.git");
    desk.git(desk.root, "init", "--quiet", "--bare", remote);
    await open(folder);
    await app.click("button", "Publish");
    await app.fill("Address", remote);
    await app.click("button", "Add and publish");
    await app.see("main is now on the remote");
    expect(desk.git(remote, "rev-parse", "main")).toBe(headOf(folder));
    expect(desk.git(folder, "rev-parse", "--abbrev-ref", "main@{upstream}")).toBe("origin/main");
  });

  it("gives a branch started from another one its own place on the remote", async () => {
    const { folder, remote } = desk.share("started");
    desk.git(folder, "switch", "--quiet", "--create", "topic", "--track", "origin/main");
    const ours = desk.commit(folder, "topic.txt", "topic\n", "feat: a topic");
    await open(folder);
    await app.clickAbove("Push 1 commit");
    await app.see("topic is now on the remote");
    await app.find("button", "Fetch");
    expect(desk.git(remote, "rev-parse", "topic")).toBe(ours);
    expect(desk.git(remote, "rev-parse", "main")).not.toBe(ours);
  });

  it("cancels a clone that takes too long", async () => {
    // Accepts connections and never answers.
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    try {
      await start();
      await app.click("button", "Clone", { part: true });
      await app.fill("Address", `http://127.0.0.1:${port}/slow.git`);
      await app.fill("Where to put it", desk.home);
      await app.click("button", "Clone");
      await app.see("Cloning slow");
      await app.click("button", "Cancel");
      await app.goneFrom("button", "Cancel");
      expect(await app.browser.$("[role=alertdialog], [role=dialog]").isExisting()).toBe(false);
      expect(existsSync(join(desk.home, "slow"))).toBe(false);
    } finally {
      server.close();
    }
  });

  it("clones from a server that asks for a password, and never shows or writes it", async () => {
    const { remote } = desk.share("private");
    const password = "s3cret-from-the-test";
    const server = await serveGit(join(remote, ".."), { name: "robin", password }, desk.env);
    try {
      await start();
      await app.click("button", "Clone", { part: true });
      await app.fill("Address", `${server.url}/private.git`);
      await app.fill("Where to put it", desk.home);
      await app.click("button", "Clone");
      await app.find("heading", "Sign in to", { part: true });
      await app.fill("User name", "robin");
      await app.click("button", "Continue");
      await app.fill("Password or access token", "wrong");
      await app.click("button", "Sign in");
      await app.see("The server refused the sign-in");
      // What was typed is still there, except the password.
      await app.click("button", "Clone");
      await app.fill("User name", "robin");
      await app.click("button", "Continue");
      await app.fill("Password or access token", password);
      await app.click("button", "Sign in");
      await app.find("tab", "private");
      expect(existsSync(join(desk.home, "private", "README.md"))).toBe(true);

      await app.browser.keys(["Control", "j"]);
      expect(await app.browser.getPageSource()).not.toContain(password);
    } finally {
      await server.close();
    }
    await app.stop();
    for (const file of readdirSync(desk.config, { recursive: true, encoding: "utf8", withFileTypes: true })) {
      if (!file.isFile()) continue;
      expect(readFileSync(join(file.parentPath, file.name), "utf8")).not.toContain(password);
    }
  });
});

describe("a conflict", () => {
  it("is resolved in the editor, up to the end of the merge", async () => {
    const folder = desk.repository("conflict");
    desk.git(folder, "switch", "--quiet", "--create", "feat/title");
    desk.commit(folder, "README.md", "# Theirs\n", "docs: their title");
    desk.git(folder, "switch", "--quiet", "main");
    desk.commit(folder, "README.md", "# Ours\n", "docs: our title");
    expect(() => desk.git(folder, "merge", "feat/title")).toThrow();
    await open(folder);
    await app.click("button", "Resolve 1 conflict");
    await app.see("Merging feat/title into main");
    // The security policy of the page must let the editor bring its styles.
    const editor = app.browser.$(".cm-editor");
    await editor.waitForDisplayed({ timeout: 15_000 });
    expect((await editor.getCSSProperty("display")).value).toBe("flex");
    await app.click("button", "Keep feat/title");
    await app.click("button", "Mark as resolved");
    await app.see("All conflicts are resolved");
    // The banner has one too.
    await app.browser.$("(//main//button[normalize-space(.)='Continue'])[last()]").click();
    await app.see("Merge completed");
    expect(desk.git(folder, "show", "HEAD:README.md")).toBe("# Theirs");
    expect(desk.git(folder, "rev-list", "--parents", "-n1", "HEAD").split(" ")).toHaveLength(3);
  });
});

describe("the console", () => {
  it("runs git, and Undo takes back what it changed", async () => {
    const folder = desk.repository("console");
    await open(folder);
    await app.browser.keys(["Control", "j"]);
    await app.click("tab", "Console");
    await app.fill("Git command", "tag -m 'first tag' v1");
    await app.browser.keys("Enter");
    await app.find("button", "Undo: Console command: tag");
    expect(desk.git(folder, "tag", "--list")).toBe("v1");
    await app.click("button", "Undo: Console command: tag");
    await app.find("button", "Redo: Console command: tag");
    expect(desk.git(folder, "tag", "--list")).toBe("");
  });
});

describe("settings", () => {
  it("opens the editor found on the computer, or the one that is chosen", async () => {
    const folder = desk.repository("edited");
    const log = desk.path("opened.txt");
    // A computer with one known editor, which only says that it was started.
    for (const name of ["code", "my editor"]) {
      desk.write(desk.path("bin", name), `#!/bin/sh\necho "${name}: $*" >> "${log}"\n`);
      chmodSync(desk.path("bin", name), 0o755);
    }
    desk.env.PATH = `${desk.path("bin")}:${desk.env.PATH}`;
    const opened = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
    await open(folder);
    await app.click("button", "Open in the editor");
    await expect.poll(opened, { timeout: 10_000 }).toBe(`code: ${folder}\n`);

    await app.command("Programs");
    await app.click("combobox", "Text editor");
    await app.click("option", "Another program…");
    await app.fill("Program", desk.path("bin", "my editor"));
    await app.click("button", "Apply");
    await app.browser.keys("Escape");
    await app.goneFrom("dialog", "Settings");
    await app.click("button", "Open in the editor");
    await expect.poll(opened, { timeout: 10_000 }).toContain(`my editor: ${folder}\n`);
  });

  it("keeps the mode, the language, the tabs and the view after a restart", async () => {
    const folder = desk.repository("durable");
    await open(folder);
    await app.click("button", "History");
    await app.command("Use Compact mode");
    await app.browser.keys(["Control", ","]);
    await app.click("button", "Language");
    await app.click("combobox", "Interface language");
    await app.click("option", "Français");
    await app.see("Langue de l’interface");
    await app.browser.keys("Escape");
    await app.stop();

    await start();
    await app.find("tab", "durable");
    await app.find("button", "Branche actuelle\u00a0: main. Changer de branche");
    const { mode, lang } = await app.browser.execute(() => ({
      mode: document.documentElement.dataset.mode,
      lang: document.documentElement.lang,
    }));
    expect({ mode, lang }).toEqual({ mode: "compact", lang: "fr" });
    await app.find("option", "docs: describe the project", { part: true });
  });
});

describe("without a usable git", () => {
  it("says how to get it, and goes on once it is there", async () => {
    const old = desk.path("old-git");
    writeFileSync(old, "#!/bin/sh\necho 'git version 2.10.0'\n", { mode: 0o755 });
    desk.configure({ tools: { gitPath: old } });
    await start();
    await app.find("heading", "Your version of git is too old");
    await app.see("sudo dnf install git");
    await app.click("button", "Check again");
    await app.see("Still no usable git");
    await app.fill("Git is somewhere else?", "/usr/bin/git");
    await app.click("button", "Check again");
    await app.find("heading", "Welcome to JSI Git");
  });
});
