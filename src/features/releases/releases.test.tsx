import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { mockHandlers } from "@/features/forge/mock";
import { mockHandlers as remoteHandlers } from "@/features/remotes/mock";
import { renderApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { openCreate } from "./actions";

const user = userEvent.setup();

it("pushes the tag before it announces the version", async () => {
  await renderApp({ account: "github", viewId: "releases" });
  const pushes = spyOn(remoteHandlers, "remote_push");
  const creates = spyOn(mockHandlers, "forge_create_release");
  void openCreate("repo-1", "v2.9.0");
  const dialog = within(await screen.findByRole("dialog", { name: "Create a release" }));
  await user.click(dialog.getByRole("button", { name: "Publish the release" }));
  await waitFor(() => expect(creates).toHaveBeenCalled());
  expect(pushes.mock.calls[0]?.[0].refs).toEqual([
    { source: "refs/tags/v2.9.0", destination: "refs/tags/v2.9.0" },
  ]);
  expect(pushes.mock.invocationCallOrder[0]).toBeLessThan(creates.mock.invocationCallOrder[0] as number);
});
