import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import type { CiRun } from "@/bindings/forge/CiRun";
import { mockHandlers } from "@/features/forge/mock";
import { renderApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { statesOf } from "./model";

const user = userEvent.setup();

it("sums up the last run of each workflow of a commit", () => {
  const run = (name: string, state: CiRun["state"], sha = "a"): CiRun => ({
    id: 1,
    name,
    state,
    sha,
    branch: null,
    event: "push",
    webUrl: null,
    createdAt: null,
    updatedAt: null,
  });
  // Newest first: the tests failed, then passed when they were run again.
  const states = statesOf([
    run("Tests", "success"),
    run("Tests", "failure"),
    run("Lint", "success"),
    run("Tests", "failure", "b"),
    run("Lint", "success", "b"),
  ]);
  expect(Object.fromEntries(states)).toEqual({ a: "success", b: "failure" });
});

it("runs the failed jobs again after a question", async () => {
  await renderApp({ account: "github", viewId: "ci" });
  const calls = spyOn(mockHandlers, "forge_rerun");
  await user.click((await screen.findAllByRole("option", { name: /Failed, Tests/ }))[0] as HTMLElement);
  await user.click(await screen.findByRole("button", { name: "Run the failed jobs again" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Run Tests again?" }));
  expect(calls).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: /Run again/ }));
  await waitFor(() => expect(calls).toHaveBeenCalledOnce());
  expect(calls.mock.calls[0]?.[0].target.target).toBe("failedJobs");
});

it("marks the commits of the history, with one request for all", async () => {
  await renderApp({ account: "github", viewId: "history" });
  const runs = spyOn(mockHandlers, "forge_ci_runs");
  expect((await screen.findAllByRole("img", { name: "Failed" })).length).toBeGreaterThan(0);
  expect(runs.mock.calls.length).toBeLessThan(2);
});
