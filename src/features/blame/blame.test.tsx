import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { useWorkspace } from "@/stores/workspace";
import { renderApp } from "@/test/app";
import { useBlameStore } from "./store";

afterEach(() => useBlameStore.setState({ repos: {} }));

const trail = () => useBlameStore.getState().repos["repo-1"]?.trail ?? [];

describe("blame view", { timeout: 20_000 }, () => {
  it("goes before the change of a line and back, from the keyboard", async () => {
    useBlameStore
      .getState()
      .open("repo-1", { path: "src/middleware/rate_limit.rs", revision: null, line: 6 });
    await renderApp({ viewId: "blame" });
    const grid = await screen.findByRole("grid", { name: "Annotated lines of src/middleware/rate_limit.rs" });
    await waitFor(() => expect(grid).toHaveFocus());
    await userEvent.keyboard("p");
    await waitFor(() => expect(trail()).toHaveLength(2));
    expect(trail().at(-1)?.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(await screen.findByText("1 step back")).toBeInTheDocument();
    (await screen.findByRole("grid")).focus();
    await userEvent.keyboard("{Backspace}");
    await waitFor(() => expect(trail()).toHaveLength(1));
    expect(trail()[0]).toMatchObject({ revision: null, line: 6 });
  });

  it("is given what to show by whoever opens it", async () => {
    await renderApp({ viewId: "blame" });
    expect(await screen.findByText("No file chosen")).toBeInTheDocument();
    useWorkspace.getState().setView("repo-1", "blame", { path: "README.md", revision: "HEAD" });
    expect(await screen.findByRole("grid", { name: "Annotated lines of README.md" })).toBeInTheDocument();
  });
});
