import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Browser, remote } from "webdriverio";

const application = resolve("target/e2e/jsi-git");
export const artifacts = resolve("e2e/artifacts");

/**
 * The preference of src/extensions/frozen.ts that shows the tools hidden while they are checked, so that
 * the tests keep proving them.
 */
const showFrozenTools = { frozenTools: { shown: true } };

/** A computer with nothing on it: its own home, settings and git configuration, in a temporary folder. */
export class Desk {
  readonly root = mkdtempSync(join(tmpdir(), "jsi-git-e2e-"));
  readonly home = join(this.root, "home");
  readonly config = join(this.root, "config");
  readonly env: NodeJS.ProcessEnv;
  private readonly frozenTools: boolean;

  /** `frozenTools: false` starts as a new user does. */
  constructor({ frozenTools = true } = {}) {
    this.frozenTools = frozenTools;
    const folder = (name: string) => {
      const path = join(this.root, name);
      mkdirSync(path, { mode: 0o700 });
      return path;
    };
    for (const name of ["home", "config"]) folder(name);
    if (frozenTools) this.configure({});
    const gitConfig = join(this.home, ".gitconfig");
    writeFileSync(
      gitConfig,
      "[user]\n\tname = Robin Mercier\n\temail = robin@example.org\n[init]\n\tdefaultBranch = main\n",
    );
    const { DISPLAY, DBUS_SESSION_BUS_ADDRESS, PATH, XAUTHORITY } = process.env;
    // Only what is listed: no agent, no token and no git variable of the user gets through.
    this.env = {
      PATH,
      DISPLAY,
      XAUTHORITY,
      DBUS_SESSION_BUS_ADDRESS,
      GDK_BACKEND: "x11",
      GTK_A11Y: "none",
      NO_AT_BRIDGE: "1",
      // The settings of GTK stay in memory.
      GSETTINGS_BACKEND: "memory",
      LIBGL_ALWAYS_SOFTWARE: "1",
      LANG: "en_US.UTF-8",
      HOME: this.home,
      XDG_CONFIG_HOME: folder("xdg-config"),
      XDG_DATA_HOME: folder("xdg-data"),
      XDG_CACHE_HOME: folder("xdg-cache"),
      XDG_STATE_HOME: folder("xdg-state"),
      XDG_RUNTIME_DIR: folder("run"),
      TMPDIR: folder("tmp"),
      JSI_GIT_CONFIG_DIR: this.config,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: gitConfig,
    };
  }

  path = (...parts: string[]) => join(this.root, ...parts);

  git(folder: string, ...args: string[]): string {
    const options = { cwd: folder, env: this.env, encoding: "utf8", stdio: "pipe" } as const;
    return execFileSync("git", args, options).trim();
  }

  write(path: string, content: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }

  commit(folder: string, file: string, content: string, message: string): string {
    this.write(join(folder, file), content);
    this.git(folder, "add", "--", file);
    this.git(folder, "commit", "--quiet", "-m", message);
    return this.git(folder, "rev-parse", "HEAD");
  }

  /** What an earlier session saved. */
  configure(settings: { interface?: Record<string, unknown>; [section: string]: unknown }): void {
    const views = {
      ...(this.frozenTools && showFrozenTools),
      ...(settings.interface?.views as object | undefined),
    };
    const saved = { ...settings, interface: { ...settings.interface, views } };
    writeFileSync(join(this.config, "settings.json"), JSON.stringify(saved));
  }

  repository(name: string): string {
    const folder = this.path("projects", name);
    mkdirSync(folder, { recursive: true });
    this.git(folder, "init", "--quiet");
    this.commit(folder, "README.md", `# ${name}\n`, "docs: describe the project");
    return folder;
  }

  /** A repository, its bare remote, and the clone of a colleague. */
  share(name: string) {
    const folder = this.repository(name);
    const remote = this.path("server", `${name}.git`);
    this.git(this.root, "init", "--quiet", "--bare", remote);
    this.git(folder, "remote", "add", "origin", remote);
    this.git(folder, "push", "--quiet", "--set-upstream", "origin", "main");
    const colleague = this.path("colleague", name);
    this.git(this.root, "clone", "--quiet", remote, colleague);
    const publish = (file: string, content: string, message: string) => {
      const oid = this.commit(colleague, file, content, message);
      this.git(colleague, "push", "--quiet", "origin", "HEAD");
      return oid;
    };
    return { folder, remote, colleague, publish };
  }

  remove(): void {
    if (this.root.startsWith(homedir())) throw new Error(`Refusing to delete ${this.root}`);
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** Any free port: other tests may be running on this machine. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

function isListening(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => done(true)).once("error", () => done(false));
    socket.once("close", () => socket.destroy());
    socket.once("connect", () => socket.end());
  });
}

/** Text as an XPath literal, which has no escape for quotes. */
const literal = (text: string) =>
  `concat("", ${text
    .split('"')
    .map((part) => `"${part}"`)
    .join(`, '"', `)})`;

/** The application running on a desk, and ways to use it as a person would: by the names on the screen. */
export class App {
  readonly desk: Desk;
  readonly browser: Browser;
  private readonly driver: ChildProcess;

  private constructor(desk: Desk, browser: Browser, driver: ChildProcess) {
    this.desk = desk;
    this.browser = browser;
    this.driver = driver;
  }

  static async start(desk: Desk): Promise<App> {
    const driverPort = await freePort();
    const nativePort = await freePort();
    mkdirSync(artifacts, { recursive: true });
    const driver = spawn(
      "tauri-driver",
      ["--port", String(driverPort), "--native-port", String(nativePort)],
      {
        env: desk.env,
        stdio: "pipe",
        // Its own group, to end all it started.
        detached: true,
      },
    );
    const log = join(artifacts, "driver.log");
    for (const stream of [driver.stdout, driver.stderr]) {
      stream?.on("data", (data: Buffer) => appendFileSync(log, data));
    }
    let failure: Error | undefined;
    driver.once("error", (error) => {
      failure = error;
    });
    try {
      // tauri-driver answers before the driver of WebKit, which it starts, and refuses sessions until then.
      const isReady = async () => (await isListening(nativePort)) && (await isListening(driverPort));
      for (let i = 0; !(await isReady()); i++) {
        if (failure || i === 100) throw new Error("tauri-driver did not start", { cause: failure });
        await sleep(100);
      }
      const browser = await remote({
        hostname: "127.0.0.1",
        port: driverPort,
        logLevel: "error",
        connectionRetryCount: 1,
        capabilities: {
          "tauri:options": { application },
          "wdio:enforceWebDriverClassic": true,
        } as WebdriverIO.Capabilities,
      });
      return new App(desk, browser, driver);
    } catch (error) {
      driver.kill();
      throw error;
    }
  }

  /** Closes the window. The desk stays, to start again on it. */
  async stop(): Promise<void> {
    if (this.driver.exitCode !== null || this.driver.signalCode !== null) return;
    const closed = this.browser.deleteSession().then(
      () => true,
      () => true,
    );
    const isClosed = await Promise.race([closed, sleep(20_000, false, { ref: false })]);
    const ended = new Promise((done) => this.driver.once("close", done));
    // The driver, WebKitWebDriver and the application.
    process.kill(-(this.driver.pid as number), isClosed ? "SIGTERM" : "SIGKILL");
    await ended;
    if (!isClosed) throw new Error("The application did not close");
  }

  async screenshot(name: string): Promise<string> {
    const path = join(artifacts, `${name.replace(/[^\w-]+/g, "-")}.png`);
    await this.browser.saveScreenshot(path);
    return path;
  }

  /** Waits for something with a role and a name. `part` accepts a longer name. */
  async find(role: Role, name: string, { part = false } = {}) {
    const element = this.browser.$(xpath(role, name, part));
    await element.waitForDisplayed({ timeout: 15_000, timeoutMsg: `No ${role} named "${name}"` });
    return element;
  }

  /** Clicks a button of the bar at the top, when the page has one of the same name. */
  async clickAbove(name: string): Promise<void> {
    const button = this.browser.$(`//header//button[normalize-space(.)=${literal(name)}]`);
    await button.waitForClickable({ timeout: 15_000, timeoutMsg: `No button "${name}" at the top` });
    await button.click();
  }

  async click(role: Role, name: string, options?: { part?: boolean }): Promise<void> {
    const element = await this.find(role, name, options);
    await element.waitForClickable({ timeout: 15_000 });
    await element.click();
  }

  /** Answers the question that comes with a repository that the application did not make itself. */
  async trust(name: string, language: Language = "en"): Promise<void> {
    const { trust } = await textsOf(language);
    const question = trust.title.replace("{{name}}", name);
    await this.find("alertdialog", question);
    await this.click("button", trust.accept);
    await this.goneFrom("alertdialog", question);
  }

  /** Opens a repository from the welcome screen, as on a first day, and trusts it. */
  async openFolder(folder: string, language: Language = "en"): Promise<void> {
    const { add, folder: field } = (await import(`../src/locales/${language}/repositories.json`)).default;
    const name = folder.split("/").at(-1) as string;
    await this.click("button", language === "en" ? "Open a folder" : "Ouvrir un dossier", { part: true });
    await this.fill(field, folder);
    await this.click("button", add.submit);
    await this.trust(name, language);
    await this.find("tab", name);
  }

  /** Opens the menu "More actions" of the page: the bar at the top has one too. */
  async more(): Promise<void> {
    const button = this.browser.$("//main//button[@aria-label='More actions']");
    await button.waitForClickable({ timeout: 15_000, timeoutMsg: "No menu of actions in the page" });
    await button.click();
  }

  /** Waits for a text on the screen: one that is shown, not only present in the page. */
  async see(text: string): Promise<void> {
    const has = `contains(normalize-space(.), ${literal(text)})`;
    // The smallest elements with the text: their ancestors have it too, and are always shown.
    const isShown = () =>
      this.browser.execute((path) => {
        const found = document.evaluate(path, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
        for (let index = 0; index < found.snapshotLength; index++) {
          const element = found.snapshotItem(index) as HTMLElement;
          const isVisible = element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
          if (isVisible && element.getClientRects().length > 0) return true;
        }
        return false;
      }, `//body//*[${has}][not(*[${has}])]`);
    await this.browser.waitUntil(isShown, { timeout: 15_000, timeoutMsg: `"${text}" did not appear` });
  }

  async goneFrom(role: Role, name: string): Promise<void> {
    // Asked in one go inside the page: the driver fails when the page changes between two questions.
    const isGone = () =>
      this.browser.execute(
        (path) => document.evaluate(path, document, null, XPathResult.BOOLEAN_TYPE).booleanValue,
        `not(${xpath(role, name, false)})`,
      );
    await this.browser.waitUntil(isGone, {
      timeout: 15_000,
      timeoutMsg: `${role} "${name}" is still there`,
    });
  }

  /** Types in the field with this label. `within` is the path of the part of the page to look in. */
  async fill(label: string, value: string, { within = "" } = {}): Promise<void> {
    const field = this.browser.$(
      `${within}//*[self::input or self::textarea][@aria-label=${literal(label)} or @id=//label[normalize-space(.)=${literal(label)}]/@for]`,
    );
    await field.waitForDisplayed({ timeout: 15_000, timeoutMsg: `No field labelled "${label}"` });
    await field.setValue(value);
    if ((await field.getValue()) === value) return;
    // After a click with the right button, the driver of WebKit types without Shift. On a busy computer, it
    // can also type twice.
    await this.browser.execute(
      (element: HTMLElement, text: string) => {
        const type = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
        Object.getOwnPropertyDescriptor(type.prototype, "value")?.set?.call(element, text);
        element.dispatchEvent(new Event("input", { bubbles: true }));
      },
      (await field.getElement()) as unknown as HTMLElement,
      value,
    );
  }

  /** Clicks a checkbox or a radio button by its label, which can be longer. */
  async tick(label: string): Promise<void> {
    const text = this.browser.$(`//label[contains(normalize-space(.), ${literal(label)})]`);
    await text.waitForClickable({ timeout: 15_000, timeoutMsg: `No label "${label}"` });
    // On a busy computer the driver of WebKit sometimes loses a click: look at the control, and click again.
    const element = (await text.getElement()) as unknown as HTMLElement;
    const isTicked = () =>
      this.browser.execute((label: HTMLElement) => {
        const control = (label as HTMLLabelElement).control;
        if (control instanceof HTMLInputElement) return control.checked;
        // Nothing to look at: take the click as done.
        const state = control?.getAttribute("aria-checked");
        return state === null || state === undefined || state !== "false";
      }, element);
    const wasTicked = await isTicked();
    await text.click();
    if (wasTicked) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const done = await this.browser.waitUntil(isTicked, { timeout: 2_000 }).catch(() => false);
      if (done) return;
      await text.click();
    }
  }

  /** Runs a command of the palette by its title. */
  async command(title: string): Promise<void> {
    await this.browser.keys(["Control", "k"]);
    const search = this.browser.$("//input[@role='combobox']");
    await search.waitForDisplayed({ timeout: 15_000 });
    await search.setValue(title);
    await this.click("option", title, { part: true });
  }
}

type Language = "en" | "fr";
const textsOf = async (language: Language) => (await import(`../src/locales/${language}/shell.json`)).default;

type Role =
  | "button"
  | "tab"
  | "radio"
  | "checkbox"
  | "option"
  | "treeitem"
  | "heading"
  | "dialog"
  | "alertdialog"
  | "menuitem"
  | "combobox";
const tags: Partial<Record<Role, string>> = {
  button: "self::button and not(@role) or ",
  heading: "self::h1 or self::h2 or self::h3 or ",
};

function xpath(role: Role, name: string, part: boolean): string {
  const text = literal(name);
  const matches = (value: string) => (part ? `contains(${value}, ${text})` : `${value}=${text}`);
  const path = `//*[${tags[role] ?? ""}@role='${role}'][${matches("normalize-space(.)")} or ${matches("@aria-label")} or @aria-labelledby=//*[${matches("normalize-space(.)")}]/@id or @id=//label[${matches("normalize-space(.)")}]/@for or ancestor::label[${matches("normalize-space(.)")}]]`;
  // Several may contain the same words.
  return part ? `(${path})[1]` : path;
}
