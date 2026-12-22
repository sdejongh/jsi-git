import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { changeSettings } from "@/ipc/mock/config";
import { renderApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { mockHandlers } from "./mock";
import { portOf, withoutLogin } from "./model";

const openTab = async (name: string) => {
  await renderApp({ viewId: "interop" });
  await userEvent.click(await screen.findByRole("tab", { name }));
};

it("reads ports and hides logins", () => {
  expect(["9418", " 1024", "80", "70000", "x"].map(portOf)).toEqual([9418, 1024, null, null, null]);
  expect(withoutLogin("https://me:secret@svn.example.org/a@b")).toBe("https://svn.example.org/a@b");
});

it("asks before replacing a file", async () => {
  const calls = spyOn(mockHandlers, "interop_fast_export");
  await openTab("History file");
  await userEvent.type(await screen.findByLabelText("File to write"), "/home/user/harbor-api.fast-export");
  await userEvent.click(screen.getByRole("button", { name: "Export" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Replace this file?" });
  expect(calls.mock.calls.map(([args]) => args.confirmed)).toEqual([false]);
  await userEvent.click(within(dialog).getByRole("button", { name: "Replace it" }));
  await waitFor(() => expect(calls.mock.calls.map(([args]) => args.confirmed)).toEqual([false, true]));
});

it("says what to install", async () => {
  await openTab("CVS");
  expect(await screen.findByText("git cvsimport is not installed")).toBeInTheDocument();
});

it("shows what would be sent to Subversion before asking", async () => {
  const calls = spyOn(mockHandlers, "interop_svn");
  await openTab("Subversion");
  // Nothing to send from a repository that does not come from there.
  expect(screen.queryByRole("button", { name: "Send my commits…" })).not.toBeInTheDocument();
  act(() => {
    changeSettings("repo-1", { type: "local" }, (own, place) => [
      ...own,
      { ...place, key: "svn-remote.svn.url", value: "https://svn.example.org/harbor" },
    ]);
  });
  await userEvent.click(screen.getByRole("tab", { name: "Share" }));
  await userEvent.click(screen.getByRole("tab", { name: "Subversion" }));
  await userEvent.click(await screen.findByRole("button", { name: "Send my commits…" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Send your commits to Subversion?" });
  expect(dialog).toHaveTextContent("4f1c2ab");
  expect(calls.mock.calls.map(([args]) => args.action.dryRun)).toEqual([true]);
  await userEvent.click(within(dialog).getByRole("button", { name: "Send" }));
  await waitFor(() => expect(calls.mock.calls.map(([args]) => args.action.dryRun)).toEqual([true, false]));
});

describe("sharing", () => {
  it("stays on this computer unless asked, and stops", async () => {
    const calls = spyOn(mockHandlers, "interop_daemon");
    await openTab("Share");
    const start = await screen.findByRole("button", { name: "Start sharing" });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    expect(await screen.findByText(/git clone git:\/\/127\.0\.0\.1:9418/)).toBeInTheDocument();
    expect(calls.mock.calls[0]?.[0].options).toEqual({ port: 9418, allowPush: false });
    await userEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
    expect(await screen.findByRole("button", { name: "Start sharing" })).toBeInTheDocument();
  });

  it("asks before letting the network in", async () => {
    const calls = spyOn(mockHandlers, "interop_daemon");
    await openTab("Share");
    await userEvent.click(await screen.findByRole("checkbox", { name: /^Let other computers connect/ }));
    const start = screen.getByRole("button", { name: "Start sharing" });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    const dialog = await screen.findByRole("alertdialog", { name: "Share without any password?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(calls).not.toHaveBeenCalled();
  });
});
