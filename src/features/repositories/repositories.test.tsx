import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { joinPath, nameFromUrl } from "@/components/path";
import { runCommand } from "@/extensions";
import { mockError, overrideMock } from "@/ipc/mock";
import { getRepositories } from "@/ipc/repo";
import { useWorkspace } from "@/stores/workspace";
import { renderApp } from "@/test/app";

describe("repositories", () => {
  it.each([
    ["https://example.org/team/project.git", "project"],
    ["git@example.org:project.git", "project"],
    ["https://example.org/team/project/", "project"],
    ["C:\\work\\project", "project"],
  ])("takes the name from %s", (url, name) => {
    expect(nameFromUrl(url)).toBe(name);
  });

  it("keeps the separator of the platform", () => {
    expect(joinPath("C:\\work\\", "a")).toBe("C:\\work\\a");
    expect(joinPath("/home/me", "a")).toBe("/home/me/a");
  });

  it("clones, previews the command, and opens the result in a tab", async () => {
    await renderApp();
    void runCommand("repo.clone");
    await userEvent.type(await screen.findByLabelText("Address"), "https://example.org/team/project.git");
    await userEvent.type(screen.getByLabelText("Where to put it"), "/home/me");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("git clone https://example.org/team/project.git /home/me/project");
    await userEvent.click(screen.getByRole("button", { name: "Clone" }));
    expect(await screen.findByRole("region", { name: "Cloning project" })).toBeInTheDocument();
    expect(await screen.findByText("project is ready")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Cloning project" })).not.toBeInTheDocument();
    await waitFor(() => expect(useWorkspace.getState().tabs).toHaveLength(2));
  });

  it("comes back with what was typed when the clone fails", async () => {
    const restore = overrideMock("repo_clone", () => {
      throw mockError("network", "could not resolve host");
    });
    await renderApp();
    void runCommand("repo.clone");
    await userEvent.type(await screen.findByLabelText("Address"), "https://example.org/a.git");
    await userEvent.type(screen.getByLabelText("Where to put it"), "/home/me");
    await userEvent.click(screen.getByRole("button", { name: "Clone" }));
    expect(await screen.findByText("The server could not be reached")).toBeInTheDocument();
    expect(await screen.findByLabelText("Address")).toHaveValue("https://example.org/a.git");
    restore();
  });

  it("adds the repositories of a folder, except those left out", async () => {
    await renderApp();
    void runCommand("repo.add");
    await userEvent.type(await screen.findByLabelText("Folder"), "/srv");
    await userEvent.click(screen.getByRole("checkbox", { name: /subfolders/ }));
    await userEvent.click(await screen.findByRole("checkbox", { name: "/srv/compass" }));
    await userEvent.click(screen.getByRole("button", { name: "Add 2 repositories" }));
    expect(await screen.findByText("2 repositories added")).toBeInTheDocument();
    expect(getRepositories().map(({ path }) => path)).toContain("/srv/field-notes");
    expect(getRepositories().map(({ path }) => path)).not.toContain("/srv/compass");
  });
});
