import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiffOptions } from "@/bindings/DiffOptions";
import type { FileDiff } from "@/bindings/FileDiff";
import { createDiff, createFileDiff, createLongDiff, createSides, createTextDiff } from "@/ipc/mock/diffs";
import { defaultDiffPreferences, useSettings } from "@/stores/settings";
import { renderInApp, type TestOptions } from "@/test/app";
import { type DiffAction, FileDiffView, type FileDiffViewProps } from ".";

const patch = "@@ -11,4 +11,4 @@ fn main\n a\n-b\n-c\n+B\n+C\n d\n@@ -40,4 +40,4 @@\n x\n-y\n+Y\n z\n w\n v";
const mock = (path: string, options: DiffOptions = {}) =>
  createDiff({ path, options, target: { type: "unstaged" } });

afterEach(() => useSettings.setState({ diff: defaultDiffPreferences }));

let showInHost: (next: FileDiff) => void;

/** Holds the difference, to replace it as a refresh does. */
function Host({ first, ...props }: Omit<FileDiffViewProps, "diff"> & { first: FileDiff }) {
  const [diff, setDiff] = useState(first);
  showInHost = setDiff;
  return <FileDiffView diff={diff} {...props} />;
}

async function setup(diff: FileDiff, props: Partial<FileDiffViewProps> = {}, options?: TestOptions) {
  const onLines = vi.fn<DiffAction["onLines"]>();
  const onFile = vi.fn();
  const actions = (["stage", "discard"] as const).map((kind) => ({
    kind,
    onLines: (change: Parameters<typeof onLines>[0]) => onLines(change),
    onFile: () => onFile(kind),
  }));
  const { unmount } = await renderInApp(<Host first={diff} actions={actions} {...props} />, options);
  const press = (keys: string) => userEvent.keyboard(keys);
  const hunks = () => onLines.mock.lastCall?.[0].hunks;
  return { onLines, onFile, press, hunks, unmount, change: (next: FileDiff) => act(() => showInHost(next)) };
}
const grid = () => screen.getByRole("grid");
const cell = (name: RegExp) => screen.getByRole("gridcell", { name });
const selected = () => screen.queryAllByRole("gridcell", { selected: true }).map((each) => each.dataset.line);
const active = () => document.getElementById(grid().getAttribute("aria-activedescendant") ?? "");

describe("choosing lines", () => {
  it("works from the keyboard and gives what git-core expects", async () => {
    const diff = createTextDiff("a b.rs", patch, { fingerprint: "00ff" });
    const options = { contextLines: 3 };
    const { onLines, press, hunks } = await setup(diff, { options });
    act(() => grid().focus());
    await press("n{ArrowDown}{ArrowDown}");
    expect(active()).toHaveTextContent("Line 12, removed: b");
    await press(" ");
    expect(active()).toHaveAttribute("aria-selected", "true");
    await press("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
    expect(selected()).toEqual(["1", "2", "3"]);
    expect(screen.getAllByText("3 lines selected")).not.toHaveLength(0);
    await press("{Enter}");
    expect(onLines).toHaveBeenLastCalledWith({
      path: "a b.rs",
      options,
      fingerprint: "00ff",
      hunks: [{ hunk: 0, lines: [1, 2, 3] }],
    });

    await press("{Escape}");
    expect(selected()).toEqual([]);
    await press("n");
    expect(active()).toHaveTextContent("Lines 40 to 43");
    await press("{Enter}");
    expect(hunks()).toEqual([{ hunk: 1 }]);
    await press(" {ArrowDown}{ArrowDown}");
    expect(selected()).toEqual(["7", "8"]);
    await press("{Control>}a{/Control}{Delete}");
    expect(hunks()).toEqual([{ hunk: 0 }, { hunk: 1 }]);
    await press("{Escape}p{ArrowDown}{Enter}");
    // An unchanged line: nothing to stage.
    expect(onLines).toHaveBeenCalledTimes(3);
  });

  it("extends a selection with Shift alone", async () => {
    const { press } = await setup(createTextDiff("a", patch));
    act(() => grid().focus());
    await press("n{ArrowDown}{ArrowDown}{Shift>}{ArrowDown}{/Shift}");
    expect(selected()).toEqual(["1", "2"]);
    await press("{Shift>}{ArrowUp}{/Shift}");
    expect(selected()).toEqual(["1"]);
  });

  it("works with clicks, Shift and dragging", async () => {
    const { hunks } = await setup(createTextDiff("a", patch), {}, { mode: "compact" });
    const gutter = (name: RegExp) => cell(name).querySelector("[data-gutter]") as Element;
    fireEvent.pointerDown(gutter(/removed:\s*b/));
    fireEvent.pointerUp(window);
    fireEvent.pointerDown(gutter(/added:\s*C/), { shiftKey: true });
    fireEvent.pointerUp(window);
    expect(selected()).toEqual(["1", "2", "3", "4"]);
    await userEvent.click(screen.getByRole("button", { name: "Stage 4 lines" }));
    expect(hunks()).toEqual([{ hunk: 0 }]);

    await userEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(selected()).toEqual([]);
    // Compact: a header of 24 pixels, then lines of 18.
    fireEvent.pointerDown(gutter(/removed:\s*c/), { clientY: 24 + 18 * 2 + 5 });
    fireEvent.pointerMove(window, { clientY: 24 + 18 * 4 + 5 });
    expect(selected()).toEqual(["2", "3", "4"]);
    fireEvent.pointerMove(window, { clientY: 24 + 18 * 3 + 5 });
    fireEvent.pointerUp(window);
    fireEvent.pointerMove(window, { clientY: 0 });
    expect(selected()).toEqual(["2", "3"]);
  });

  it("follows one column, side by side", async () => {
    useSettings.getState().setDiff({ view: "split" });
    const { press } = await setup(createTextDiff("a", patch));
    act(() => grid().focus());
    await press("n{ArrowDown}{ArrowDown}");
    expect(active()).toHaveTextContent("Line 12, added: B");
    await press("{ArrowLeft}");
    expect(active()).toHaveTextContent("Line 12, removed: b");
    await press("{Shift>}{ArrowDown}{/Shift}");
    expect(selected()).toEqual(["1", "2"]);
  });

  it("offers the actions of a block, and a menu from the keyboard", async () => {
    const { hunks, press } = await setup(createTextDiff("a", patch));
    await userEvent.click(screen.getAllByRole("button", { name: "Discard block" })[1] as HTMLElement);
    expect(hunks()).toEqual([{ hunk: 1 }]);
    act(() => grid().focus());
    await press("n{ArrowDown}{ArrowDown}{Shift>}{F10}{/Shift}");
    await userEvent.click(await screen.findByRole("menuitem", { name: /Stage 1 line/ }));
    expect(hunks()).toEqual([{ hunk: 0, lines: [1] }]);
  });

  it("waits for the action, and keeps the selection until the lines are gone", async () => {
    let finish = () => {};
    const { onLines, press, change } = await setup(createTextDiff("a", patch, { fingerprint: "1" }));
    onLines.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    act(() => grid().focus());
    await press("n {Enter}{Enter}");
    expect(onLines).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Stage 4 lines" })).toBeDisabled();
    await act(async () => finish());
    expect(selected()).toHaveLength(4);
    const rest = createTextDiff("a", patch.slice(patch.indexOf("@@ -40")), { fingerprint: "2" });
    change(rest);
    expect(selected()).toEqual([]);
    expect(screen.getByText("The file changed, so the selection was cleared")).toBeInTheDocument();
  });

  it("is absent when there is nothing to do with the lines", async () => {
    const { press } = await setup(createTextDiff("a", patch), { actions: [] });
    expect(grid()).not.toHaveAttribute("aria-multiselectable");
    expect(screen.queryByRole("button", { name: /Stage|Discard/ })).not.toBeInTheDocument();
    act(() => grid().focus());
    await press("n{ArrowDown}{ArrowDown} {Control>}a{/Control}");
    expect(active()).not.toHaveAttribute("aria-selected");
    expect(document.querySelector("[data-gutter]")).toBeNull();
  });
});

describe("when only the whole file can be chosen", () => {
  it.each([
    ["renamed", mock("src/lib/currency.ts"), /a new name cannot be split/],
    ["in conflict", mock("package.json"), /The file is in conflict/],
    ["a link", createTextDiff("a", patch, { newMode: "120000", canSelectLines: false }), /symbolic link/],
  ])("says why for a file that is %s", async (_, diff, reason) => {
    const { onFile } = await setup(diff);
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(selected()).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Stage whole file" }));
    expect(onFile).toHaveBeenCalledWith("stage");
  });

  it("can show the hidden whitespace again", async () => {
    useSettings.getState().setDiff({ whitespace: "ignoreAll" });
    const options = { whitespace: "ignoreAll" as const };
    await setup(mock("src/config.rs", options), { options });
    await userEvent.click(screen.getByRole("button", { name: "Show space changes" }));
    expect(useSettings.getState().diff.whitespace).toBe("show");
  });
});

describe("contents without lines", () => {
  const content = (value: FileDiff["content"], values: Partial<FileDiff> = {}) =>
    createFileDiff("dir/file", { content: value, ...values });

  it.each([
    [content({ type: "binary" }), "Not a text file"],
    [content({ type: "tooLarge" }), "This difference is very long"],
    [content({ type: "unchanged" }, { change: "added", oldMode: null }), "The file is empty"],
    [content({ type: "unchanged" }, { newMode: "100755" }), "Only the permissions changed"],
    [
      content({ type: "unchanged" }, { change: "renamed", originalPath: "old" }),
      "The content did not change",
    ],
    [mock("vendor/charts"), "The submodule uses another commit"],
  ])("explains itself: %#", async (diff, title) => {
    const { onFile } = await setup(diff);
    expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Discard all changes to the file" }));
    expect(onFile).toHaveBeenCalledWith("discard");
  });

  it("loads a very long difference on request", async () => {
    const onLoadLarge = vi.fn();
    await setup(content({ type: "tooLarge" }), { onLoadLarge, actions: [] });
    await userEvent.click(screen.getByRole("button", { name: "Show it anyway" }));
    expect(onLoadLarge).toHaveBeenCalled();
  });

  it("names what changed besides the content", async () => {
    await setup(
      createTextDiff("a", patch, { newMode: "100755", originalPath: "caf\0e9", change: "renamed" }),
    );
    expect(screen.getByText("Now executable")).toBeInTheDocument();
    expect(screen.getByText("caf\ufffd")).toBeInTheDocument();
  });

  it("sends back a path that is not valid UTF-8 unchanged", async () => {
    const { onLines } = await setup(createTextDiff("caf\0e9.txt", patch));
    expect(screen.getByRole("grid", { name: "Changes in caf\ufffd.txt" })).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Stage block" })[0] as HTMLElement);
    expect(onLines.mock.lastCall?.[0].path).toBe("caf\0e9.txt");
  });
});

describe("lines", () => {
  it("show missing and changed line endings", async () => {
    await setup(createTextDiff("a", "@@ -1 +1 @@\n-a\r\n+a\n\\ No newline at end of file"));
    expect(cell(/added:\s*a/)).toHaveTextContent("No line break at end of file");
    expect(screen.queryByText("CRLF")).not.toBeInTheDocument();
    act(() => useSettings.getState().setDiff({ showWhitespace: true }));
    expect(screen.getByText("CRLF")).toBeInTheDocument();
  });

  it("show changed line endings without being asked", async () => {
    await setup(mock("legacy/print.css"));
    expect(screen.getAllByText("CRLF")).toHaveLength(2);
  });

  it("never interpret what the repository contains", async () => {
    const code = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    await setup(createTextDiff("a.txt", `@@ -0,0 +1 @@\n+${code}`));
    expect(cell(/added:/)).toHaveTextContent(code);
    expect(document.querySelector("img, script")).toBeNull();
  });

  it("are cut when they are huge", async () => {
    await setup(createTextDiff("a.txt", `@@ -0,0 +1 @@\n+${"x".repeat(50_000)}`));
    expect(cell(/added:/).textContent?.length).toBeLessThan(2_200);
    await userEvent.click(screen.getByRole("button", { name: "Show 48000 more characters" }));
    expect(cell(/added:/).textContent?.length).toBeGreaterThan(50_000);
  });

  it("keep their indentation when they wrap, and their text whole", async () => {
    await setup(createTextDiff("a", "@@ -0,0 +1 @@\n+\tindented\n"));
    const code = within(grid()).getByText("indented");
    expect(code.style.paddingLeft).toBe("4ch");
    expect(code).toHaveTextContent("\tindented", { normalizeWhitespace: false });
  });

  it("are coloured", async () => {
    await setup(mock("src/config.rs"));
    await waitFor(() => expect(document.querySelector(".tok-keyword")).toHaveTextContent("pub"));
    act(() => useSettings.getState().setDiff({ syntaxColours: false }));
    expect(document.querySelector(".tok-keyword")).toBeNull();
  });

  it("of a conflict say where they come from", async () => {
    await setup(mock("package.json"), { actions: [] });
    expect(cell(/pageSize = 50/)).toHaveTextContent("Only in yours");
    expect(cell(/pageSize = 100/)).toHaveTextContent("Only in theirs");
    expect(cell(/<<<<<<</)).toHaveTextContent("Conflict marker");
  });

  it("are only rendered when visible", async () => {
    await setup(createLongDiff("big.sql", 100_000));
    expect(grid()).toHaveAttribute("aria-rowcount", "100001");
    expect(screen.getAllByRole("row").length).toBeLessThan(80);
  });
});

describe("hidden lines", () => {
  it("are read on request, and the block keeps its place for git-core", async () => {
    const onReadContext = vi.fn(async ({ newStart, count }: { newStart: number; count: number }) =>
      Array.from({ length: count }, (_, i) => `context ${newStart + i}`),
    );
    const { press, hunks } = await setup(createTextDiff("a", patch), { onReadContext });
    await userEvent.click(screen.getByRole("button", { name: "Show 10 hidden lines" }));
    expect(onReadContext).toHaveBeenCalledWith({ oldStart: 1, newStart: 1, count: 10 });
    expect(await screen.findByText("context 10")).toBeInTheDocument();
    act(() => grid().focus());
    await press("nn{Enter}");
    expect(hunks()).toEqual([{ hunk: 1 }]);
    await press("e");
    expect(onReadContext).toHaveBeenLastCalledWith({ oldStart: 20, newStart: 20, count: 20 });
  });

  it("stop at the end of the file", async () => {
    const onReadContext = vi.fn(async () => ["last"]);
    await setup(createTextDiff("a", patch), { onReadContext });
    await userEvent.click(screen.getByRole("button", { name: "Show following lines" }));
    expect(await screen.findByText("last")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show following lines" })).not.toBeInTheDocument();
  });

  it("say when they cannot be read", async () => {
    const onReadContext = vi.fn(() => Promise.reject(new Error("gone")));
    await setup(createTextDiff("a", patch), { onReadContext });
    await userEvent.click(screen.getByRole("button", { name: "Show 10 hidden lines" }));
    expect(await screen.findByText("The lines could not be read")).toBeInTheDocument();
  });
});

it("holds comments under a line, with their own keyboard", async () => {
  const onAddComment = vi.fn();
  const onReply = vi.fn();
  const annotations = new Map([
    ["new:12" as const, <textarea key="c" aria-label="Reply" onChange={onReply} />],
  ]);
  const { press } = await setup(createTextDiff("a", patch), { annotations, onAddComment });
  await userEvent.type(screen.getByRole("textbox", { name: "Reply" }), "nn e");
  expect(screen.getByRole("textbox")).toHaveValue("nn e");
  act(() => grid().focus());
  await press("n{ArrowDown}{ArrowDown}c");
  expect(onAddComment).toHaveBeenLastCalledWith({ side: "old", line: 12 });
  fireEvent.click(within(cell(/added:\s*C/)).getByRole("button", { name: "Comment on line 13" }));
  expect(onAddComment).toHaveBeenLastCalledWith({ side: "new", line: 13 });
});

describe("images", () => {
  it("are only ever the source of an image element, even for an SVG", async () => {
    URL.createObjectURL = vi.fn(() => "blob:image");
    URL.revokeObjectURL = vi.fn();
    const path = "figures/schéma général.svg";
    const { unmount } = await setup(mock(path), { sides: createSides(path) });
    expect(grid()).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Image" }));
    const image = screen.getByRole("img", { name: `${path}, new version` });
    expect(image).toHaveAttribute("src", "blob:image");
    expect(document.querySelector("circle[r='40']")).toBeNull();
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:image");
  });

  it("are compared in four ways once their size is known", async () => {
    URL.createObjectURL = vi.fn(() => "blob:image");
    const path = "public/logo.png";
    await setup(mock(path), { sides: createSides(path) });
    for (const image of screen.getAllByRole("img", { name: /logo.png,/ })) {
      Object.defineProperties(image, { naturalWidth: { value: 64 }, naturalHeight: { value: 32 } });
      fireEvent.load(image);
    }
    expect(screen.getAllByText(/64 × 32 · 241 bytes/)).toHaveLength(2);
    await userEvent.click(screen.getByRole("radio", { name: "Fade" }));
    fireEvent.change(screen.getByRole("slider"), { target: { value: "80" } });
    expect(screen.getByRole("img", { name: /new version/ })).toHaveStyle({ opacity: "0.8" });
    expect(useSettings.getState().diff.imageComparison).toBe("onion");
  });

  it("say why they cannot be shown", async () => {
    const sides = createSides("public/logo.png");
    const pointer = sides.new && { ...sides.new, isLfsPointer: true, mime: "text/plain" };
    await setup(mock("public/logo.png"), { sides: { old: null, new: pointer } });
    expect(screen.getByRole("heading", { name: "Stored with Git LFS" })).toBeInTheDocument();
  });
});

it("remembers the view options", async () => {
  await setup(createTextDiff("a", patch));
  await userEvent.click(screen.getByRole("radio", { name: "Side by side" }));
  expect(grid()).toHaveAttribute("aria-colcount", "2");
  await userEvent.click(screen.getByRole("button", { name: "View options" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Wrap long lines" }));
  expect(useSettings.getState().diff).toMatchObject({ view: "split", wrap: false });
  expect(JSON.parse(localStorage.getItem("settings") ?? "{}").state.diff.view).toBe("split");
});

it("speaks French", async () => {
  await setup(createTextDiff("a", patch), {}, { language: "fr" });
  expect(screen.getAllByRole("button", { name: "Indexer le bloc" })).toHaveLength(2);
  expect(cell(/ajoutée\u00a0:\s*B/)).toBeInTheDocument();
  expect(screen.getByText(/Pour n’agir que sur quelques lignes/)).toBeInTheDocument();
});
