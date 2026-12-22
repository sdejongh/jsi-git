import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PromptRequest } from "@/bindings/PromptRequest";
import { undoOperation } from "@/extensions";
import { type MockHandler, mockError, overrideMock } from "@/ipc/mock";
import { queryClient } from "@/ipc/queries";
import { getRepository } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { useOperations } from "@/stores/operations";
import { usePrompts } from "@/stores/prompts";
import { renderApp } from "@/test/app";
import { runPull, runPush } from "./header/useSync";

const restores: (() => void)[] = [];
const override = (command: string, handler: MockHandler) => {
  const spy = vi.fn(handler);
  restores.push(overrideMock(command, spy));
  return spy;
};
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  usePrompts.setState({ questions: [] });
});

/** Waits for the state of the repository, which the header needs too. */
async function repository(repoId: string): Promise<Repository> {
  await waitFor(() => expect(getRepository(repoId)?.loaded).toBe(true));
  return getRepository(repoId) as Repository;
}

describe("switching branch", () => {
  it("asks what to do with changes that are in the way", async () => {
    await renderApp({ tabs: ["repo-1"] });
    const spy = override("branch_switch", ({ changes }: { changes: string }) =>
      changes === "keep"
        ? { type: "blocked", files: ["src/config.rs"], untracked: [] }
        : { type: "switched", stash: { index: 0, oid: "a" }, conflicts: [], notRestored: [] },
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Current branch: feat/rate-limits. Switch branch" }),
    );
    await userEvent.click(await screen.findByRole("option", { name: /develop/ }));
    const dialog = await screen.findByRole("dialog", { name: "Your changes are in the way of develop" });
    expect(dialog).toHaveTextContent("src/config.rs");
    await userEvent.click(within(dialog).getByRole("button", { name: /Put them in a stash/ }));
    expect(await screen.findByText("Now on develop")).toBeInTheDocument();
    expect(spy.mock.calls.map(([args]) => (args as { changes: string }).changes)).toEqual(["keep", "stash"]);
  });
});

describe("pull and push", () => {
  it("asks how to combine two histories, once", async () => {
    await renderApp({ tabs: ["repo-1"] });
    const pulling = runPull(await repository("repo-1"));
    await userEvent.click(await screen.findByRole("button", { name: /^Rebase/ }));
    expect(await pulling).toBe(true);
    expect(await screen.findByText("Your commits were put on top of them.")).toBeInTheDocument();
  });

  it("explains a push that the server refused, and offers the way out", async () => {
    await renderApp({ tabs: ["repo-1"] });
    await runPush(await repository("repo-1"));
    expect(await screen.findByText("The remote has commits you don’t have")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pull, then push" })).toBeInTheDocument();
    expect(useOperations.getState().operations[0]?.status).toBe("failed");
  });

  it("asks for an address when there is no remote", async () => {
    await renderApp({ tabs: ["repo-7"] });
    const push = override("remote_push", () => ({
      success: true,
      refs: [{ url: "", source: null, destination: "refs/heads/main", status: "created", summary: "" }],
      messages: "",
    }));
    void runPush(await repository("repo-7"));
    await userEvent.type(await screen.findByLabelText("Address"), "/srv/dotfiles.git");
    await userEvent.click(screen.getByRole("button", { name: "Add and publish" }));
    expect(await screen.findByText("main is now on the remote")).toBeInTheDocument();
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ remote: "origin", options: { setUpstream: true } }),
    );
  });
});

describe("undo", () => {
  it("names an undo after what it reverted, and takes back the older buttons", async () => {
    await renderApp({ tabs: ["repo-1"] });
    await runPull(await repository("repo-1"), { mode: "merge" });
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
    await undoOperation("repo-1");
    expect(await screen.findByRole("button", { name: "Redo: Pull: feat/rate-limits" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("asks before it overwrites newer work", async () => {
    await renderApp({ tabs: ["repo-1"] });
    const spy = override("undo_undo", ({ force }: { force: boolean }) =>
      force
        ? { type: "done", redo: null }
        : { type: "changedSince", conflicts: [{ type: "ref", name: "refs/heads/main" }] },
    );
    void undoOperation("repo-1");
    const dialog = await screen.findByRole("alertdialog", { name: "The repository changed since then" });
    expect(dialog).toHaveTextContent("main has moved");
    await userEvent.click(within(dialog).getByRole("button", { name: "Undo anyway" }));
    expect(await screen.findByText("Undone")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe("questions of git", () => {
  const request: PromptRequest = {
    id: "p1",
    repoId: "repo-1",
    opId: null,
    kind: "password",
    message: "Password for 'https://robin@git.example.org': ",
    host: "git.example.org",
    username: "robin",
    keyPath: null,
    fingerprint: null,
    canRemember: true,
    isRetry: false,
  };
  const ask = (values: Partial<PromptRequest> = {}) =>
    act(() =>
      usePrompts
        .getState()
        .add({ type: "prompt", id: values.id ?? "p1", request: { ...request, ...values } }),
    );

  it("says who asks for the password and why, and keeps the answer nowhere", async () => {
    await renderApp({ tabs: ["repo-1"] });
    const reply = override("prompt_reply", () => null);
    ask();
    const dialog = await screen.findByRole("dialog", { name: "Password for git.example.org" });
    expect(dialog).toHaveTextContent("to check the account robin");
    const field = screen.getByLabelText("Password or access token");
    expect(field).toHaveAttribute("type", "password");
    await userEvent.type(field, "s3cret{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(reply).toHaveBeenCalledWith({
      promptId: "p1",
      answer: { type: "value", value: "s3cret", remember: "session" },
    });
    const known = JSON.stringify([
      useOperations.getState(),
      usePrompts.getState(),
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data ?? null),
    ]);
    expect(known).not.toContain("s3cret");
  });

  it("does not offer the keyring when there is none", async () => {
    override("credential_status", () => mockError("keyringUnavailable", "no keyring"));
    await renderApp({ tabs: ["repo-1"] });
    queryClient.removeQueries({ queryKey: ["app", "keyring"] });
    ask();
    expect(await screen.findByText(/No keyring is available/)).toBeInTheDocument();
  });

  it("shows the fingerprint of an unknown server, and refuses by default", async () => {
    await renderApp({ tabs: ["repo-1"] });
    const reply = override("prompt_reply", () => null);
    ask({ kind: "hostKey", fingerprint: "SHA256:abc", canRemember: false });
    const dialog = await screen.findByRole("alertdialog", { name: "Do you trust git.example.org?" });
    expect(dialog).toHaveTextContent("SHA256:abc");
    await waitFor(() => expect(screen.getByRole("button", { name: "Do not connect" })).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(reply).toHaveBeenCalledWith({ promptId: "p1", answer: { type: "confirm", accepted: false } }),
    );
  });

  it("cancels the operation when the editor is closed", async () => {
    await renderApp({ tabs: ["repo-1"] });
    const reply = override("editor_reply", () => null);
    const editor = { id: "e1", repoId: "repo-1", opId: null, fileName: "MERGE_MSG", content: "Merge\n" };
    act(() =>
      usePrompts.getState().add({ type: "editor", id: "e1", request: { ...editor, file: "commitMessage" } }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Cancel the operation" }));
    expect(reply).toHaveBeenCalledWith({ promptId: "e1", content: null });
  });
});

it("says how to install git when it is missing", async () => {
  const { unmount } = await renderApp({ language: "fr" });
  unmount();
  override("app_info", () => ({
    version: "0.1.0",
    platform: "windows",
    git: { type: "unusable", error: mockError("gitNotFound", "not found") },
    problems: [],
  }));
  await renderApp({ language: "fr" });
  expect(await screen.findByRole("heading", { name: "Git n’est pas installé" })).toBeInTheDocument();
  expect(screen.getByText(/Git for Windows/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Vérifier à nouveau" }));
  expect(await screen.findByRole("tree", { name: "Modifications" })).toBeInTheDocument();
});
