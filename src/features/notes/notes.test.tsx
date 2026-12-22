import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderApp, renderInApp } from "@/test/app";
import { clickInToast } from "@/test/toast";
import { dropNote, mergeInto, openNote, writeNote } from "./actions";
import { mockHandlers } from "./mock";
import { choices, fullName, isName, isUnresolved, shortName } from "./namespaces";

const repoId = "repo-1";
const usual = "refs/notes/commits";
const show = (object: string, namespace = usual) =>
  (mockHandlers.notes_show as (args: object) => string | null)({ repoId, namespace, object });

describe("lists of notes", () => {
  it("hides the prefix that all have", () => {
    expect(shortName("refs/notes/ci/tests")).toBe("ci/tests");
    expect([fullName("review"), fullName("refs/notes/review")]).toEqual([
      "refs/notes/review",
      "refs/notes/review",
    ]);
    expect(choices({ refs: ["refs/notes/x"], defaultRef: usual })).toEqual([usual, "refs/notes/x"]);
    expect(["review", "", "a b", "a..b"].map(isName)).toEqual([true, false, false, false]);
  });

  it("knows a text that still has the marks of git", () => {
    expect(isUnresolved("<<<<<<< refs/notes/a\nx\n=======\ny\n>>>>>>> b\n")).toBe(true);
    expect(isUnresolved("a <<<<<<< b\n")).toBe(false);
  });
});

describe("changing notes", () => {
  it("writes one and undoes it", async () => {
    await renderInApp(null);
    const before = show("HEAD");
    await act(async () => void (await writeNote(repoId, usual, "HEAD", "New text", false)));
    expect(show("HEAD")).toContain("New text");
    await clickInToast("Undo");
    await waitFor(() => expect(show("HEAD")).toBe(before));
  });

  it("removes one and undoes it", async () => {
    await renderInApp(null);
    const before = show("HEAD");
    await act(async () => void (await dropNote(repoId, usual, "HEAD")));
    expect(show("HEAD")).toBeNull();
    await clickInToast("Undo");
    await waitFor(() => expect(show("HEAD")).toBe(before));
  });

  it("starts from the existing text, and refuses an empty one", async () => {
    await renderInApp(null);
    act(() => void openNote(repoId, "HEAD"));
    const field = await screen.findByLabelText("Text");
    await waitFor(() => expect(field).toHaveValue((show("HEAD") as string).trimEnd()));
    await userEvent.clear(field);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Write something")).toBeInTheDocument();
    expect(show("HEAD")).not.toBeNull();
  });
});

it("asks for a decision when two lists disagree, before the merge can end", async () => {
  await renderApp({ viewId: "notes" });
  await act(async () => void (await mergeInto(repoId, usual, "refs/notes/review", "manual")));
  expect((await screen.findAllByText("1 note needs your decision")).length).toBeGreaterThan(0);
  const finish = await screen.findByRole("button", { name: "Finish the merge" });
  expect(finish).toBeDisabled();
});
