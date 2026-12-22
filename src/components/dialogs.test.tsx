import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderInApp } from "@/test/app";
import { formatCommand } from "./CommandPreview";
import { confirmDestructive } from "./ConfirmDialog";
import { Explain } from "./Explain";
import { Field } from "./Field";
import { Input } from "./Input";

describe("confirmDestructive", () => {
  const ask = () =>
    confirmDestructive({
      title: "Force push feature/login?",
      description: "The remote branch will be replaced by yours.",
      losses: [{ key: "1", label: "fix: session" }],
      confirmLabel: "Force push",
      command: "git push --force-with-lease",
      acknowledge: "I have told my team",
    });

  it("names the losses and waits for the acknowledgement", async () => {
    await renderInApp(null);
    const answer = ask();
    const dialog = await screen.findByRole("alertdialog", { name: "Force push feature/login?" });
    expect(dialog).toHaveTextContent("fix: session");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    const confirm = screen.getByRole("button", { name: "Force push" });
    expect(confirm).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(confirm);
    expect(await answer).toBe(true);
  });

  it("means no when closed with Escape", async () => {
    await renderInApp(null);
    const answer = ask();
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    expect(await answer).toBe(false);
  });
});

describe("Explain", () => {
  it("is visible in Guided mode only", async () => {
    const { unmount } = await renderInApp(<Explain>Plain words</Explain>);
    expect(screen.getByText("Plain words")).toBeInTheDocument();
    unmount();
    await renderInApp(<Explain>Plain words</Explain>, { mode: "compact" });
    expect(screen.queryByText("Plain words")).not.toBeInTheDocument();
  });

  it("can be dismissed for good when it is a tip", async () => {
    await renderInApp(<Explain tipId="test">Plain words</Explain>);
    await userEvent.click(screen.getByRole("button", { name: "Got it, don’t show again" }));
    expect(screen.queryByText("Plain words")).not.toBeInTheDocument();
  });
});

describe("Field", () => {
  it("links the control to its label and error", async () => {
    await renderInApp(
      <Field label="Name" error="Already taken">
        <Input />
      </Field>,
    );
    const input = screen.getByRole("textbox", { name: "Name" });
    expect(input).toHaveAccessibleDescription("Already taken");
    expect(input).toBeInvalid();
  });
});

describe("formatCommand", () => {
  it("quotes what a shell would split and drops empty options", () => {
    expect(formatCommand("commit", false, null, "-m", "it's done", "--", "a b.txt")).toBe(
      "git commit -m 'it'\\''s done' -- 'a b.txt'",
    );
  });
});
