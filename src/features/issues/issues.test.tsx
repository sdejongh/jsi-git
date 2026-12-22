import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { mockHandlers } from "@/features/forge/mock";
import { mockRepo } from "@/ipc/mock";
import { renderApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { branchNameOf } from "./model";

const user = userEvent.setup();

it("names a branch after an issue", () => {
  expect(branchNameOf(12, "Été : les roses gèlent (encore !)")).toBe("12-ete-les-roses-gelent-encore");
  expect(branchNameOf(3, "???")).toBe("3");
  expect(branchNameOf(7, "word ".repeat(30)).length).toBeLessThanOrEqual(40);
});

it("creates an issue, then a branch for it", async () => {
  await renderApp({ account: "gitea", viewId: "issues" });
  await user.click(await screen.findByRole("button", { name: "New" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Create an issue" }));
  await user.type(dialog.getByLabelText("Title", { selector: "input" }), "Totals are wrong");
  await user.click(dialog.getByRole("button", { name: "Create the issue" }));
  expect(await screen.findByRole("heading", { name: "Issue #43" })).toBeVisible();
  await user.click(await screen.findByRole("button", { name: "Create a branch" }));
  await user.click(await screen.findByRole("button", { name: "Create and switch" }));
  await waitFor(() => expect(mockRepo("repo-1").summary.branch.name).toBe("43-totals-are-wrong"));
});

it("changes the labels once the list closes", async () => {
  await renderApp({ account: "gitea", viewId: "issues" });
  const calls = spyOn(mockHandlers, "forge_set_labels");
  await user.click(await screen.findByRole("option", { name: /Tokyo/ }));
  await user.click(await screen.findByRole("button", { name: "Choose the labels" }));
  await user.click(await screen.findByRole("checkbox", { name: "documentation" }));
  expect(calls).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(calls).toHaveBeenCalledOnce());
  expect(calls.mock.calls[0]?.[0]).toMatchObject({ subject: "issue", labels: ["bug", "documentation"] });
});
