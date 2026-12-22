import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { overrideMock } from "@/ipc/mock";
import { renderApp } from "@/test/app";

/** The example of a feature test: the real shell, on the mock backend. */
describe("repo-info", () => {
  it("shows where the repository is and its remotes", async () => {
    await renderApp({ tabs: ["repo-1"], viewId: "repo-info" });
    expect(await screen.findByText("/home/robin/work/harbor-api")).toBeInTheDocument();
    expect(await screen.findByText("git@git.example.org:client/harbor-api.git")).toBeInTheDocument();
  });

  it("explains an error and tries again", async () => {
    const restore = overrideMock("repo_details", () => {
      throw { kind: "LockHeld", message: "locked" };
    });
    await renderApp({ tabs: ["repo-1"], viewId: "repo-info" });
    expect(await screen.findByText("Another git process is running")).toBeInTheDocument();
    restore();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("SHA-1")).toBeInTheDocument();
  });

  it("opens the folder with its shortcut", async () => {
    const open = vi.fn();
    const restore = overrideMock("app_open_folder", open);
    await renderApp({ tabs: ["repo-1"] });
    await userEvent.keyboard("{Control>}{Shift>}E{/Shift}{/Control}");
    await waitFor(() => expect(open).toHaveBeenCalledWith({ repoId: "repo-1" }));
    restore();
  });

  it("warns about a shallow clone until dismissed", async () => {
    await renderApp({ tabs: ["repo-3"] });
    expect(await screen.findByText("Partial history")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Partial history")).not.toBeInTheDocument();
  });
});
