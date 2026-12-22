import { join } from "node:path";
import { it } from "vitest";
import { App, Desk } from "./app";

// Takes a picture of each tool in the three modes, to look at them: nothing is checked.
// JSI_GIT_TOUR=1 npm run e2e -- tour

const looks = [
  { mode: "guided", theme: "light", language: "en", size: [1280, 800] },
  { mode: "compact", theme: "dark", language: "fr", size: [1024, 700] },
  { mode: "visual", theme: "light", language: "fr", size: [1600, 1000] },
] as const;
for (const { mode, theme, language, size } of looks) {
  it.runIf(process.env.JSI_GIT_TOUR)(
    `tour ${mode}`,
    async () => {
      const desk = new Desk();
      desk.configure({ interface: { mode, theme, language }, onboarded: true });
      const folder = desk.repository("orchard");
      desk.commit(folder, "src/été.txt", "un\n", "feat: a longer message to read");
      desk.write(join(folder, ".gitattributes"), "* text=auto\n*.png binary\n");
      desk.git(folder, "notes", "add", "-m", "Checked on a real machine");
      desk.git(folder, "config", "alias.lg", "log --graph");
      const app = await App.start(desk);
      const en = language === "en";
      try {
        await app.browser.setWindowSize(size[0], size[1]);
        await app.click("button", en ? "Open a folder" : "Ouvrir un dossier", { part: true });
        await app.fill(en ? "Folder" : "Dossier", folder);
        await app.click("button", en ? "Open" : "Ouvrir");
        await app.find("tab", "orchard", { part: true });
        const shot = async (name: string) => {
          await app.browser.pause(900);
          await app.screenshot(`tour-${mode}-${name}`);
        };
        const go = async (command: string, name: string) => {
          await app.command(command);
          await shot(name);
        };
        const tab = async (label: string, name: string) => {
          await app.click("tab", label);
          await shot(name);
        };
        const T = (await import(`../src/locales/${language}/config.json`)).default;
        const H = (await import(`../src/locales/${language}/hooks.json`)).default;
        const M = (await import(`../src/locales/${language}/maintenance.json`)).default;
        const N = (await import(`../src/locales/${language}/notes.json`)).default;
        const I = (await import(`../src/locales/${language}/internals.json`)).default;
        const X = (await import(`../src/locales/${language}/interop.json`)).default;
        await go(T.commands.everyday, "config-everyday");
        await tab(T.tabs.profiles, "config-profiles");
        await tab(T.tabs.aliases, "config-aliases");
        await tab(T.tabs.attributes, "config-attributes");
        await tab(T.tabs.mailmap, "config-mailmap");
        await tab(T.tabs.all, "config-all");
        await app.command(H.command);
        await app.click("option", H.hook["pre-commit"].label, { part: true });
        await shot("hooks");
        await app.command(M.command.integrity);
        await tab(M.tabs.overview, "maint-overview");
        await tab(M.tabs.automatic, "maint-automatic");
        await tab(M.tabs.steps, "maint-steps");
        await tab(M.tabs.reports, "maint-reports");
        await go(N.command, "notes");
        await go(I.command.objects, "int-objects");
        await tab(I.tabs.refs, "int-refs");
        await tab(I.tabs.index, "int-index");
        await tab(I.tabs.storage, "int-storage");
        await go(X.command, "interop");
        await tab(X.tabs.svn, "interop-svn");
        await tab(X.tabs.share, "interop-share");
        await app.click("button", en ? "History" : "Historique");
        await app.click("option", "feat: a longer message", { part: true });
        await shot("history");
      } finally {
        await app.screenshot(`tour-${mode}-last`).catch(() => {});
        await app.stop();
        desk.remove();
      }
    },
    240_000,
  );
}
