import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { runCommand } from "@/extensions";
import { useWorkspace } from "@/stores/workspace";
import { renderApp } from "@/test/app";
import { joinPath, nameFromUrl } from "./dialogs";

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
    expect(await screen.findByText("project is ready")).toBeInTheDocument();
    await waitFor(() => expect(useWorkspace.getState().tabs).toHaveLength(2));
  });
});
