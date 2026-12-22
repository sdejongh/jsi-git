import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { mockRepo, overrideMock } from "@/ipc/mock";
import { getRepository } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import AccountsPanel from "./AccountsPanel";
import { openAccount, publish } from "./actions";
import { mockHandlers } from "./mock";
import { toRepositoryName } from "./PublishDialog";

const user = userEvent.setup();

describe("accounts", () => {
  it("are added with a token, after an explanation of what is wrong with it", async () => {
    await renderInApp(<AccountsPanel />);
    await user.click(await screen.findByRole("button", { name: "Add an account" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Add an account" }));
    await user.click(dialog.getByRole("radio", { name: "Gitea" }));
    await user.type(dialog.getByLabelText("Address"), "git.example.org");
    await user.type(dialog.getByLabelText("Access token"), "expired");
    expect(await dialog.findByText("This server runs Gitea.")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Add the account" }));
    expect(await dialog.findByText(/The platform refused the token/)).toBeVisible();
    await user.clear(dialog.getByLabelText("Access token"));
    await user.type(dialog.getByLabelText("Access token"), "limited");
    await user.click(dialog.getByRole("button", { name: "Add the account" }));
    expect(await screen.findByText(/lacks some permissions: workflow/)).toBeInTheDocument();
    await waitFor(() => expect(useSettings.getState().forge.accounts).toHaveLength(1));
    expect(JSON.stringify(useSettings.getState().forge)).not.toContain("limited");
    expect(await screen.findByRole("button", { name: "Check" })).toBeVisible();
  });

  it("do not send a token in clear without asking", async () => {
    const calls = spyOn(mockHandlers, "forge_add_account");
    await renderInApp(null);
    void openAccount();
    const dialog = within(await screen.findByRole("dialog", { name: "Add an account" }));
    await user.click(dialog.getByRole("radio", { name: "Gitea" }));
    await user.type(dialog.getByLabelText("Address"), "http://git.example.org");
    await user.type(dialog.getByLabelText("Access token"), "secret");
    expect(dialog.getByRole("button", { name: "Add the account" })).toBeDisabled();
    await user.click(dialog.getByRole("checkbox", { name: /without encryption/ }));
    await user.click(dialog.getByRole("button", { name: "Add the account" }));
    await waitFor(() => expect(calls).toHaveBeenCalled());
    expect(calls.mock.calls[0]?.[0]).toMatchObject({ allowInsecureHttp: true, useForGit: false });
  });

  it("are checked and removed in the settings", async () => {
    await renderApp({ account: "gitlab" });
    useUi.getState().openSettings("forge");
    await user.click(await screen.findByRole("button", { name: "Check" }));
    expect(await screen.findByText(/The account works/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    const question = await screen.findByRole("alertdialog", { name: "Remove robin from git.example.org?" });
    await user.click(within(question).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(useSettings.getState().forge.accounts).toEqual([]));
  });
});

describe("cloning from an account", () => {
  it("fills the address, by HTTPS or by SSH", async () => {
    await renderApp({ account: "gitea" });
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox"), "Clone");
    await user.click((await screen.findAllByRole("option", { name: /Clone/ }))[0] as HTMLElement);
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByRole("radio", { name: "My accounts" }));
    await user.click(await dialog.findByRole("option", { name: /robin\/compass/ }));
    const address = dialog.getByLabelText("Address", { selector: "input" });
    expect(address).toHaveValue("https://git.example.org/robin/compass.git");
    await user.click(dialog.getByRole("radio", { name: "SSH" }));
    expect(address).toHaveValue("git@git.example.org:robin/compass.git");
  });
});

describe("publishing", () => {
  it("makes a name that every platform accepts", () => {
    expect(toRepositoryName("Mémoire de fin d’études")).toBe("Memoire-de-fin-d-etudes");
    expect(toRepositoryName(".hidden")).toBe("hidden");
  });

  it("creates the repository, adds the remote and pushes", async () => {
    await renderInApp(null, { account: "github" });
    const creates = spyOn(mockHandlers, "forge_create_repository");
    const repo = getRepository("repo-1") as Repository;
    const { remotes } = mockRepo(repo.id);
    remotes.length = 0;
    void publish(repo);
    const dialog = within(await screen.findByRole("dialog", { name: "Publish this repository" }));
    await user.click(await dialog.findByRole("radio", { name: /^Public/ }));
    await user.click(dialog.getByRole("button", { name: "Create as public…" }));
    const question = within(await screen.findByRole("alertdialog"));
    expect(creates).not.toHaveBeenCalled();
    await user.click(question.getByRole("button", { name: "Publish as public" }));
    await waitFor(() => expect(mockRepo(repo.id).remotes).toHaveLength(1));
    expect(creates.mock.calls[0]?.[0]).toMatchObject({ confirmed: true, new: { visibility: "public" } });
    expect(mockRepo(repo.id).remotes[0]).toMatchObject({
      name: "origin",
      urls: ["https://git.example.org/robin/harbor-api.git"],
    });
  });
});

it("says what to do when the platform limits the requests", async () => {
  const restore = overrideMock("forge_pulls", () => {
    throw {
      kind: "forgeRateLimited",
      message: "API rate limit exceeded",
      command: null,
      exitCode: null,
      stderr: "",
      forge: { kind: "rateLimited", message: "API rate limit exceeded", resetAt: 1_900_000_000 },
    };
  });
  await renderApp({ account: "github", viewId: "pulls" });
  expect(await screen.findByText("Too many requests to the platform")).toBeVisible();
  expect(screen.getByText(/Requests are accepted again at/)).toBeVisible();
  restore();
});
