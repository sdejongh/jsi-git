import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockRepo, overrideMock } from "@/ipc/mock";
import { getRepository } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { renderInApp } from "@/test/app";
import { ApplyTab } from "./ApplyTab";
import { mockHandlers } from "./mock";
import { SendTab } from "./SendTab";
import { rememberExport } from "./store";

const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});
function spy(command: string) {
  const calls = vi.fn(mockHandlers[command] as (args: unknown) => unknown);
  restores.push(overrideMock(command, calls));
  return calls;
}
/** A tab reads the repository once the registry is loaded. */
const Tab = ({ of: Shown }: { of: typeof ApplyTab }) => (
  <Shown repo={getRepository("repo-1") as Repository} />
);

const patch = "diff --git a/src/a.rs b/src/a.rs\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -1 +1 @@\n-a\n+b\n";
const mail = `From ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nFrom: Zoé <zoe@example.org>\nSubject: [PATCH] a fix\n\n---\n${patch}`;
const paste = (text: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Patch" }), { target: { value: text } });

describe("applying a patch", () => {
  it("checks it first, then makes a commit of a mail", async () => {
    await renderInApp(<Tab of={ApplyTab} />);
    paste(mail);
    expect(await screen.findByText("It applies, and touches 1 file")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Make 1 commit" }));
    expect(await screen.findByText("1 commit added from a patch")).toBeInTheDocument();
    expect(mockRepo("repo-1").commits[0]?.subject).toBe("a fix");
  });

  it("does not offer what cannot work", async () => {
    await renderInApp(<Tab of={ApplyTab} />);
    paste(patch.replace("+b", "+CONFLICT"));
    expect(await screen.findByText("It does not apply as it is (1 file)")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Apply to my files" });
    expect(button).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    await userEvent.click(screen.getByRole("checkbox", { name: /Apply what fits/ }));
    await waitFor(() => expect(button).toBeEnabled());
  });
});

describe("sending patches", () => {
  const open = async () => {
    rememberExport("repo-1", ["/tmp/0001-a.patch", "/tmp/0002-b.patch"]);
    await renderInApp(<Tab of={SendTab} />);
    const preview = screen.getByRole("button", { name: "Preview the sending…" });
    expect(preview).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "To" }), {
      target: { value: "Zoé <zoe@example.org>, list@example.org" },
    });
    await userEvent.click(screen.getByRole("checkbox", { name: "0002-b.patch" }));
    await userEvent.click(preview);
    return screen.findByRole("alertdialog", { name: "Send 1 mail now?" });
  };

  it("names the recipients, and sends nothing when the answer is no", async () => {
    const sent = spy("patch_email_send");
    const dialog = await open();
    expect(within(dialog).getByText("zoe@example.org")).toBeInTheDocument();
    expect(within(dialog).getByText("list@example.org")).toBeInTheDocument();
    // Enter must not send.
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends exactly what was previewed", async () => {
    const sent = spy("patch_email_send");
    const dialog = await open();
    await userEvent.click(within(dialog).getByRole("button", { name: "Send to 2 people" }));
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(sent.mock.lastCall?.[0]).toMatchObject({
      confirmed: true,
      request: { patches: ["/tmp/0001-a.patch"], to: ["Zoé <zoe@example.org>", "list@example.org"] },
    });
  });

  it("refuses what is not an address", async () => {
    rememberExport("repo-1", ["/tmp/0001-a.patch"]);
    await renderInApp(<Tab of={SendTab} />);
    fireEvent.change(screen.getByRole("textbox", { name: "To" }), { target: { value: "zoe" } });
    expect(screen.getByText("“zoe” is not an address.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview the sending…" })).toBeDisabled();
  });
});
