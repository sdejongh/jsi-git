import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import { settingsOf, settingValue } from "@/ipc/mock/config";
import { prepare, renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { clickInToast } from "@/test/toast";
import { applyIdentity, editValue, removeValue, saveSetting } from "./actions";
import { appendLine } from "./attributes";
import { canonical, keyProblem, stateOf, toChoice } from "./everyday";
import { mockHandlers } from "./mock";
import { isSameIdentity } from "./profiles";

const repoId = "repo-1";
const entry = (scope: ConfigEntry["scope"], value: string | null, key = "user.email"): ConfigEntry => ({
  key,
  value,
  scope,
  origin: `/${scope}`,
  isMasked: false,
  runsProgram: false,
});
const entries = () => (mockHandlers.config_entries as (args: object) => ConfigEntry[])({ repoId });

describe("reading settings", () => {
  it("finds what is written in a scope, what it hides and what hides it", () => {
    const all = [entry("system", "a"), entry("global", "b"), entry("local", "c"), entry("local", "d")];
    expect(stateOf(all, "user.email", "local")).toMatchObject({
      own: [{ value: "c" }, { value: "d" }],
      inherited: { value: "b" },
      hiddenBy: null,
    });
    expect(stateOf(all, "User.Email", "global")).toMatchObject({
      inherited: { value: "a" },
      hiddenBy: { value: "d" },
    });
  });

  it("keeps the case of a subsection only", () => {
    expect(canonical("Branch.Feat/One.Remote")).toBe("branch.Feat/One.remote");
  });

  it("understands the ways to say yes", () => {
    const setting = { key: "fetch.prune", values: ["true", "false"] };
    expect(["yes", "ON", "1", "no", ""].map((value) => toChoice(setting, value))).toEqual([
      "true",
      "true",
      "true",
      "false",
      "false",
    ]);
    // Not an answer: shown as it is.
    expect(toChoice({ key: "pull.rebase", values: ["false", "true", "merges"] }, "interactive")).toBe(
      "interactive",
    );
  });

  it("says why a name is refused", () => {
    expect(["core.editor", "url.a b.insteadOf", "editor", ".x", "core.1x", "core."].map(keyProblem)).toEqual([
      null,
      null,
      "section",
      "section",
      "name",
      "name",
    ]);
  });

  it("compares identities, whatever is left empty", () => {
    expect(isSameIdentity({ name: "A", signingKey: "" }, { name: "A" })).toBe(true);
    expect(isSameIdentity({ name: "A" }, { name: "A", signCommits: true })).toBe(false);
  });

  it("adds a rule after a file without a last newline", () => {
    expect(appendLine("a", "b")).toBe("a\nb\n");
    expect(appendLine("", "b")).toBe("b\n");
  });
});

describe("changing settings", () => {
  it("sets one for a repository, and Undo removes it", async () => {
    await renderInApp(null);
    await act(async () => void (await saveSetting(repoId, "local", "user.email", "robin@work.example")));
    expect(settingValue(repoId, "user.email")?.value).toBe("robin@work.example");
    // The other repositories keep theirs.
    expect(settingValue("repo-2", "user.email")?.value).toBe("robin@example.org");
    await clickInToast("Undo");
    await waitFor(() => expect(settingValue(repoId, "user.email")?.value).toBe("robin@example.org"));
  });

  it("removes one, and Undo writes the same value", async () => {
    await renderInApp(null);
    await act(async () => void (await saveSetting(repoId, "global", "init.defaultBranch", null)));
    expect(settingValue(repoId, "init.defaultbranch")).toBeUndefined();
    await clickInToast("Undo");
    await waitFor(() => expect(settingValue(repoId, "init.defaultbranch")?.value).toBe("main"));
  });

  it("asks before a loss that it cannot repair", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "config_unset_all");
    const masked = entries().find(({ isMasked }) => isMasked) as ConfigEntry;
    expect(JSON.stringify(entries())).not.toContain("t0ken");
    const removing = removeValue(repoId, masked, []);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).not.toHaveTextContent("t0ken");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await removing).toBe(false);
    expect(calls).not.toHaveBeenCalled();
  });

  it("changes one value and leaves its neighbours", async () => {
    await renderInApp(null);
    await act(async () => {
      await saveSetting(repoId, "local", "remote.origin.push", "a");
      await (mockHandlers.config_add as (args: object) => unknown)({
        repoId,
        target: { type: "local" },
        key: "remote.origin.push",
        value: "b",
      });
    });
    const both = entries().filter(({ key }) => key === "remote.origin.push");
    await act(async () => void (await editValue(repoId, both[0] as ConfigEntry, both.slice(1), "c")));
    const values = settingsOf(repoId).filter(({ key }) => key === "remote.origin.push");
    expect(values.map(({ value }) => value)).toEqual(["c", "b"]);
  });

  it("gives a repository an identity, and takes back the whole of the previous one", async () => {
    await renderInApp(null);
    const before = settingsOf(repoId).filter(({ scope }) => scope === "local").length;
    await act(
      async () => void (await applyIdentity(repoId, { name: "R. Mercier", email: "r@work.example" }, "Done")),
    );
    expect(settingValue(repoId, "user.name")?.value).toBe("R. Mercier");
    await clickInToast("Undo");
    await waitFor(() => expect(settingValue(repoId, "user.name")?.value).toBe("Robin Mercier"));
    expect(settingsOf(repoId).filter(({ scope }) => scope === "local")).toHaveLength(before);
  });
});

describe("the view", () => {
  it("saves the name typed for this repository only", async () => {
    const calls = spyOn(mockHandlers, "config_set");
    await renderApp({ viewId: "config" });
    const field = await screen.findByLabelText("Your name");
    expect(field).toHaveValue("");
    await userEvent.type(field, "Robin at work{Enter}");
    await screen.findByText("Saved: Your name");
    expect(calls.mock.calls[0]?.[0]).toMatchObject({
      repoId,
      target: { type: "local" },
      key: "user.name",
      value: "Robin at work",
    });
  });

  it("warns before saving a program", async () => {
    await renderApp({ viewId: "config" });
    await userEvent.click(await screen.findByRole("tab", { name: "Aliases" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add an alias" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("Short name"), "hello");
    await userEvent.type(within(dialog).getByLabelText("Command"), "!echo hello");
    expect(await within(dialog).findByText("Git will run this as a program")).toBeInTheDocument();
  });

  it("shows no secret", async () => {
    await renderApp({ viewId: "config" });
    await userEvent.click(await screen.findByRole("tab", { name: "All settings" }));
    await screen.findByRole("listbox", { name: /.+/ });
    expect(document.body).not.toHaveTextContent("t0ken");
  });
});

it("starts from the same settings in each test", async () => {
  await prepare();
  expect(settingValue(repoId, "user.name")?.value).toBe("Robin Mercier");
});
