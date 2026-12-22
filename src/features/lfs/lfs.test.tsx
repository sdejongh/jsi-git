import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { listLfsPatterns } from "@/ipc/lfs";
import { mockRepo } from "@/ipc/mock";

import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { migrate, unlock } from "./actions";
import { mockHandlers } from "./mock";
import { canUntrack, patternFor, readPatterns, readReport, showPattern, stateOf } from "./model";

const repoId = "repo-1";

describe("what git-lfs says", () => {
  it("reads the weights, or keeps the text", () => {
    expect(readReport("*.zip          \t3.0 MB\t1/1 file \t100%\n*.a b\t2 KB\t2/2 files\t50%\n")).toEqual([
      { pattern: "*.zip", size: "3.0 MB", files: "1/1 file" },
      { pattern: "*.a b", size: "2 KB", files: "2/2 files" },
    ]);
    expect(readReport("Something new")).toBeNull();
    expect(readReport("")).toBeNull();
  });

  it("knows where a file is", () => {
    const file = { path: "a", size: 1, oid: "1" };
    expect(stateOf({ ...file, isDownloaded: true, isCheckedOut: true })).toBe("here");
    expect(stateOf({ ...file, isDownloaded: true, isCheckedOut: false })).toBe("pointer");
    expect(stateOf({ ...file, isDownloaded: false, isCheckedOut: false })).toBe("missing");
  });
});

describe("patterns", () => {
  it("are one per line or separated by commas", () => {
    expect(readPatterns("*.psd, *.zip\n my file.mp4 ,\n*.psd")).toEqual(["*.psd", "*.zip", "my file.mp4"]);
    expect(showPattern("my[[:space:]]file.mp4")).toBe("my file.mp4");
  });

  it("are proposed from a file", () => {
    expect(patternFor("art/logo.psd")).toBe("*.psd");
    expect(patternFor("art.v2/LICENSE")).toBe("art.v2/LICENSE");
    expect(patternFor(".env")).toBe(".env");
  });

  it("can only be left where git-lfs edits them", () => {
    const pattern = { pattern: "*.a", source: ".gitattributes", isLockable: false, isExcluded: false };
    expect(canUntrack(pattern)).toBe(true);
    expect(canUntrack({ ...pattern, source: "art/.gitattributes" })).toBe(false);
    expect(canUntrack({ ...pattern, isExcluded: true })).toBe(false);
  });
});

describe("the screen", () => {
  it("says what it is, then chooses files", async () => {
    await renderApp({ viewId: "lfs" });
    expect(await screen.findByText("No large file is kept apart")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Choose files" }));
    const dialog = await screen.findByRole("dialog", { name: "Files to keep with Git LFS" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: /^Files/ }), "*.psd, a b.mp4");
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep them with LFS" }));
    expect(await screen.findByText("2 kinds of files are kept with Git LFS")).toBeInTheDocument();
    expect((await listLfsPatterns(repoId)).map(({ pattern }) => showPattern(pattern))).toEqual([
      "*.psd",
      "a b.mp4",
    ]);
  });

  it("says when the program is missing", async () => {
    await renderApp({ tabs: ["repo-3"], viewId: "lfs" });
    expect(await screen.findByText("Git LFS is not installed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Look for it again" })).toBeInTheDocument();
  });
});

describe("what cannot be brought back", () => {
  it("asks before releasing the lock of someone else", async () => {
    await renderInApp(null);
    const web = "repo-2";
    const calls = spyOn(mockHandlers, "lfs_unlock");
    const lock = { id: "17", path: "art/banner.psd", owner: "Ana Costa", lockedAt: "2026-05-04T09:12:00Z" };
    const unlocking = unlock(web, lock, null, true);
    const dialog = await screen.findByRole("alertdialog", { name: /art\/banner\.psd for someone else/ });
    expect(within(dialog).getByText(/Ana Costa may be changing this file/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await unlocking;
    expect(calls).not.toHaveBeenCalled();
  });

  it("asks before replacing published commits, not local ones, which Undo brings back", async () => {
    await renderInApp(null);
    const repo = repoId;
    mockRepo(repo).files = [];
    const calls = spyOn(mockHandlers, "lfs_migrate");
    const everything = migrate(repo, "import", { include: ["*.zip"], everything: true }, true);
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await everything;
    expect(calls).not.toHaveBeenCalled();
    await act(async () => void (await migrate(repo, "import", { include: ["*.zip"] }, false)));
    expect(calls).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument());
  });
});
