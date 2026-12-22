import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App, Desk } from "./app";
import { FakeGitea } from "./gitea";

let desk: Desk;
let app: App | undefined;
let server: FakeGitea;

beforeEach(async () => {
  desk = new Desk();
  // The keyring of the application, in its own memory: the one of the user is never touched.
  desk.env.JSI_GIT_KEYRING = "memory";
  server = new FakeGitea(desk);
  await server.start();
});

afterEach(async ({ task }) => {
  if (task.result?.state === "fail") await app?.screenshot(`failed-${task.name}`).catch(() => {});
  await app?.stop();
  app = undefined;
  await server.close();
  desk.remove();
});

async function start(): Promise<App> {
  app = await App.start(desk);
  return app;
}

async function open(folder: string): Promise<App> {
  const ui = await start();
  await ui.click("button", "Open a folder", { part: true });
  await ui.fill("Folder", folder);
  await ui.click("button", "Open");
  await ui.find("tab", folder.split("/").at(-1) as string);
  return ui;
}

/** Clicks a button of the dialog that is above the others. */
async function clickOnTop(ui: App, name: string): Promise<void> {
  const dialog = "(//*[@role='dialog' or @role='alertdialog'])[last()]";
  const button = ui.browser.$(`${dialog}//button[normalize-space(.)='${name}']`);
  await button.waitForClickable({ timeout: 15_000, timeoutMsg: `No button "${name}" on top` });
  await button.click();
}

/** The address of the server: the dialog below can have a field of the same name. */
async function fillAddress(ui: App): Promise<void> {
  const label = "(//*[@role='dialog'])[last()]//label[normalize-space(.)='Address']";
  await ui.browser.$(`//input[@id=${label}/@for]`).setValue(server.url);
}

/** Adds the account in the dialog that is open. The token also serves git. */
async function signIn(ui: App): Promise<void> {
  await ui.find("dialog", "Add an account");
  await ui.click("radio", "Gitea");
  await fillAddress(ui);
  await ui.fill("Access token", server.token);
  await ui.tick("Also use the token for git");
  await ui.click("button", "Add the account");
  await ui.goneFrom("dialog", "Add an account");
}

/** The repository of the server, with a clone that this account can push from. */
function shared(name: string): string {
  const folder = desk.repository(name);
  server.host(`robin/${name}`, folder);
  desk.git(folder, "remote", "add", "origin", `${server.url}/robin/${name}.git`);
  // What a clone would have written: the server asks for a password.
  desk.git(folder, "update-ref", "refs/remotes/origin/main", "refs/heads/main");
  desk.git(folder, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  desk.git(folder, "branch", "--quiet", "--set-upstream-to=origin/main");
  return folder;
}

const files = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => existsSync(path) && statSync(path).isFile());

/** Looks for the token on the screen, in the log of the commands, and in every file of the desk. */
async function expectSecret(ui: App): Promise<void> {
  await ui.browser.keys(["Control", "j"]);
  expect(await ui.browser.getPageSource()).not.toContain(server.token);
  await ui.stop();
  app = undefined;
  expect(server.suspicious).toEqual([]);
  const holding = files(desk.root).filter((path) => readFileSync(path).includes(server.token));
  expect(holding).toEqual([]);
}

describe("an account", () => {
  it("explains a wrong token, then clones a private repository, and keeps the token secret", async () => {
    server.host("robin/garden", desk.repository("garden"), { description: "Plants and seasons" });
    const ui = await start();
    await ui.click("button", "Clone", { part: true });
    await ui.click("button", "Add an account");
    await ui.click("radio", "Gitea");
    await fillAddress(ui);
    await ui.fill("Access token", "wrong");
    await ui.click("button", "Add the account");
    await ui.see("The platform refused the token");
    await ui.screenshot("forge-wrong-token");
    await signIn(ui);

    await ui.click("radio", "My accounts");
    await ui.click("option", "robin/garden", { part: true });
    await ui.screenshot("forge-clone");
    await ui.fill("Where to put it", desk.home);
    await ui.click("button", "Clone");
    await ui.find("tab", "garden");
    expect(existsSync(join(desk.home, "garden", "README.md"))).toBe(true);
    expect(desk.git(join(desk.home, "garden"), "remote", "get-url", "origin")).toBe(
      `${server.url}/robin/garden.git`,
    );
    await expectSecret(ui);
  });

  it("asks for the token again when the keyring lost it", async () => {
    const folder = shared("lost");
    let ui = await open(folder);
    await ui.click("button", "Pull requests");
    await ui.see("No account for 127.0.0.1");
    await ui.goneFrom("dialog", "Open a repository");
    await ui.screenshot("forge-no-account");
    await ui.click("button", "Add an account");
    await signIn(ui);
    await ui.see("No open pull request");
    await ui.stop();

    ui = await start();
    await ui.click("button", "Pull requests");
    await ui.see("The token of this account is missing");
    await ui.click("button", "Replace the token");
    await ui.fill("Access token", server.token);
    await ui.browser.keys("Enter");
    await ui.see("No open pull request");

    // The rest of the application does not need the server.
    await server.close();
    await ui.click("button", "Issues");
    await ui.see("The platform cannot be reached");
    await ui.screenshot("forge-offline");
    await ui.click("button", "Branches");
    await ui.find("treeitem", "main", { part: true });
    server = new FakeGitea(new Desk());
  });
});

describe("a repository that is only here", () => {
  it("is published, and asks before showing it to everyone", async () => {
    const folder = desk.repository("été 2026");
    const ui = await open(folder);
    await ui.command("Publish on a hosting platform");
    await ui.click("button", "Add an account");
    await signIn(ui);
    await ui.tick("Public");
    await ui.screenshot("forge-publish");
    await ui.click("button", "Create as public…");
    await ui.see("Everyone will see on 127.0.0.1");
    await clickOnTop(ui, "Cancel");
    expect(existsSync(server.folder("robin/ete-2026"))).toBe(false);
    await ui.tick("Private");
    await ui.click("button", "Create and push");
    await ui.see("Published main");
    expect(server.isPrivate("robin/ete-2026")).toBe(true);
    expect(server.git("robin/ete-2026", "rev-parse", "main")).toBe(desk.git(folder, "rev-parse", "main"));
    expect(desk.git(folder, "rev-parse", "--abbrev-ref", "main@{upstream}")).toBe("origin/main");
    await expectSecret(ui);
  });
});

describe("a pull request", () => {
  it("is created from the current branch, commented, reviewed line by line and merged", async () => {
    const folder = shared("garden");
    desk.git(folder, "switch", "--quiet", "--create", "feat/roses");
    const roses = desk.commit(folder, "roses.txt", "red\nwhite\n", "feat: plant roses");
    const ui = await open(folder);
    await ui.click("button", "Pull requests");
    await ui.click("button", "Add an account");
    await signIn(ui);

    await ui.click("button", "New");
    await ui.find("dialog", "Create a pull request");
    await ui.see("feat/roses is pushed to origin first.");
    await ui.fill("Description", "Two **colours**.\n\n<script>alert(1)</script>");
    await ui.screenshot("forge-create-pull");
    await ui.click("button", "Push and create");
    await ui.find("heading", "Pull request #1");
    expect(server.git("robin/garden", "rev-parse", "feat/roses")).toBe(roses);
    expect(server.pulls[0]).toMatchObject({
      title: "feat: plant roses",
      source: "feat/roses",
      target: "main",
    });

    await ui.fill("Comment", "Lovely.");
    await ui.click("button", "Send");
    await ui.see("Lovely.");
    expect(server.comments.get(1)?.[0]?.body).toBe("Lovely.");
    await ui.screenshot("forge-pull");

    await ui.click("tab", "Files");
    await ui.see("white");
    await ui.browser.execute(() => {
      const button = document.querySelector<HTMLElement>("[aria-label^='Comment on line']");
      button?.click();
    });
    await ui.fill("Comment on this line", "Which red?");
    await ui.click("button", "Send");
    await ui.see("Which red?");
    expect(server.reviews[0]?.comments[0]).toMatchObject({ path: "roses.txt", position: 1 });
    await ui.screenshot("forge-pull-files");

    await ui.click("tab", "Checks");
    await ui.see("All the checks passed");
    await ui.click("button", "Merge…");
    await ui.find("dialog", "Merge #1?");
    await ui.tick("Delete the branch feat/roses on the server");
    await ui.screenshot("forge-merge");
    await ui.click("button", "Merge");
    await ui.see("#1 is merged");
    expect(server.git("robin/garden", "log", "-1", "--format=%P", "main").split(" ")[1]).toBe(roses);
    expect(server.git("robin/garden", "branch", "--list", "feat/roses")).toBe("");
    await ui.clickAbove("Fetch");
    await expect
      .poll(() => desk.git(folder, "rev-parse", "origin/main"), { timeout: 15_000 })
      .toBe(server.git("robin/garden", "rev-parse", "main"));
    await expectSecret(ui);
  });

  it("is checked out here to try it", async () => {
    const folder = shared("garden");
    const colleague = desk.path("colleague");
    desk.git(desk.root, "clone", "--quiet", server.folder("robin/garden"), colleague);
    desk.git(colleague, "switch", "--quiet", "--create", "fix/typo");
    const fix = desk.commit(colleague, "README.md", "# The garden\n", "docs: fix a typo");
    desk.git(colleague, "push", "--quiet", "origin", "fix/typo");
    server.git("robin/garden", "update-ref", "refs/pull/5/head", fix);
    const base = desk.git(folder, "rev-parse", "main");
    const pull = { title: "Fix a typo", body: "", source: "fix/typo", target: "main", head: fix, base };
    server.pulls.push({ number: 5, ...pull, state: "open", merged: false });
    const ui = await open(folder);
    await ui.click("button", "Pull requests");
    await ui.click("button", "Add an account");
    await signIn(ui);
    await ui.click("option", "Fix a typo", { part: true });
    await ui.click("button", "Check out here");
    await ui.find("button", "Current branch: fix/typo. Switch branch");
    expect(desk.git(folder, "rev-parse", "HEAD")).toBe(fix);
    expect(desk.git(folder, "rev-parse", "--abbrev-ref", "fix/typo@{upstream}")).toBe("origin/fix/typo");
  });
});

describe("an issue", () => {
  it("is created, then gets its branch, and is closed", async () => {
    const folder = shared("garden");
    const ui = await open(folder);
    await ui.click("button", "Issues");
    await ui.click("button", "Add an account");
    await signIn(ui);
    await ui.click("button", "New");
    await ui.find("dialog", "Create an issue");
    await ui.fill("Title", "Été : les roses gèlent");
    await ui.fill("Description", "- [x] seen\n- [ ] solved");
    await ui.click("button", "Create the issue");
    await ui.find("heading", "Issue #1");
    await ui.screenshot("forge-issue");
    await ui.click("button", "Create a branch");
    await ui.click("button", "Create and switch");
    await ui.find("button", "Current branch: 1-ete-les-roses-gelent. Switch branch");
    expect(desk.git(folder, "branch", "--show-current")).toBe("1-ete-les-roses-gelent");
    await ui.browser.$("//main//button[normalize-space(.)='Close']").click();
    await ui.see("#1 is closed");
    expect(server.issues[0]?.state).toBe("closed");
  });
});

describe("builds and releases", () => {
  it("shows the builds, and announces a version from a tag that it pushes", async () => {
    const folder = shared("garden");
    desk.git(folder, "tag", "v1.0.0");
    const ui = await open(folder);
    await ui.command("Show the builds and tests");
    await ui.click("button", "Add an account");
    await signIn(ui);
    await ui.click("option", "docs: describe the project", { part: true });
    await ui.see("windows");
    await ui.find("button", "Run the failed jobs again");
    await ui.screenshot("forge-builds");
    await ui.click("button", "History");
    await ui.browser
      .$("//main//*[@aria-label='History']//*[@role='img' and @aria-label='Failed']")
      .waitForDisplayed({ timeout: 15_000 });
    // The mark is in the page a moment before it is painted.
    await ui.browser.pause(300);
    await ui.screenshot("forge-history");

    await ui.command("Create a release");
    await ui.fill("Notes", "The first one.");
    await ui.click("button", "Publish the release");
    await ui.see("The release v1.0.0 is published");
    expect(server.releases[0]).toMatchObject({ tag_name: "v1.0.0", body: "The first one.", draft: false });
    expect(server.git("robin/garden", "rev-parse", "v1.0.0")).toBe(desk.git(folder, "rev-parse", "v1.0.0"));
    await ui.find("option", "v1.0.0", { part: true });
    await ui.screenshot("forge-releases");
  });
});
