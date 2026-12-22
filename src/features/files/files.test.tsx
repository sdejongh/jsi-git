import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { overrideMock } from "@/ipc/mock";
import { renderApp } from "@/test/app";
import { mockHandlers } from "./mock";
import { initialFiles, useFilesStore } from "./store";

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  useFilesStore.setState({ repos: {} });
});

const tree = () => screen.findByRole("tree", { name: "Files and folders" }, { timeout: 10_000 });
const slow = { timeout: 10_000 };
const item = async (name: RegExp) => within(await tree()).findByRole("treeitem", { name }, slow);

describe("files", { timeout: 90_000 }, () => {
  it("opens folders and a file from the keyboard", async () => {
    await renderApp({ viewId: "files" });
    await item(/Folder\s*src/);
    (await tree()).focus();
    const active = async () => within(await tree()).getByRole("treeitem", { selected: true });
    // Down to "src", open it, then down to "config.rs".
    for (let i = 0; i < 20; i++) {
      await userEvent.keyboard("{ArrowDown}");
      if ((await active()).textContent?.match(/Folder\s*src/)) break;
    }
    await userEvent.keyboard("{ArrowRight}");
    await item(/File\s*config\.rs/);
    for (let i = 0; i < 20; i++) {
      await userEvent.keyboard("{ArrowDown}");
      if ((await active()).textContent?.match(/File\s*config\.rs/)) break;
    }
    expect(await screen.findByRole("grid", { name: "Content of src/config.rs" }, slow)).toBeInTheDocument();
  });

  it("shows a name that is not UTF-8 and reads it with its exact path", async () => {
    const read = vi.fn(mockHandlers.files_read as (args: unknown) => unknown);
    restore = overrideMock("files_read", read);
    useFilesStore.setState({ repos: { "repo-1": { ...initialFiles, expanded: ["fixtures"] } } });
    await renderApp({ viewId: "files" });
    await userEvent.click(await item(/File\s*caf�/));
    await waitFor(() =>
      expect(read).toHaveBeenCalledWith(expect.objectContaining({ path: "fixtures/caf\0e9.txt" })),
    );
  });

  it("says why a file cannot be shown, and reads it when asked", async () => {
    useFilesStore.setState({ repos: { "repo-1": { ...initialFiles, expanded: ["data"] } } });
    await renderApp({ viewId: "files" });
    await userEvent.click(await item(/File\s*events\.sql/));
    expect(await screen.findByText("Too large to show")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Read it anyway" }));
    expect(await screen.findByRole("grid")).toBeInTheDocument();
  });

  it("asks before replacing a file outside the repository", async () => {
    const save = vi.fn(mockHandlers.files_save as (args: unknown) => unknown);
    restore = overrideMock("files_save", save);
    useFilesStore.setState({ repos: { "repo-1": { ...initialFiles, revision: "HEAD" } } });
    await renderApp({ viewId: "files" });
    const once = async () => {
      await userEvent.click(await item(/File\s*README\.md/));
      await screen.findByRole("grid", { name: "Content of README.md" }, slow);
      // From the keyboard: jsdom takes clicks near a resizable pane for clicks on its separator.
      (screen.getAllByRole("button", { name: "More actions" }).at(-1) as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await userEvent.click(await screen.findByRole("menuitem", { name: "Save this version as…" }));
      const dialog = await screen.findByRole("dialog", { name: "Save this version as" });
      await userEvent.type(within(dialog).getByRole("textbox", { name: "Save to" }), "/tmp/out/README.md");
      await userEvent.click(within(dialog).getByRole("button", { name: "Save the file" }));
    };
    await once();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await once();
    const confirm = await screen.findByRole("alertdialog", { name: "Replace the existing file?" });
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ confirmed: false }));
    await userEvent.click(within(confirm).getByRole("button", { name: "Replace the file" }));
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
          destination: "/tmp/out/README.md",
          confirmed: true,
          options: { filters: false, overwrite: true },
        }),
      ),
    );
  });
});
