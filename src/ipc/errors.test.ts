import { describe, expect, it } from "vitest";
import { prepare } from "@/test/app";
import { call } from "./client";
import { describeError, GitError, normalizeError } from "./errors";

describe("normalizeError", () => {
  it("reads the payload of the backend", () => {
    const error = normalizeError({
      kind: "authFailed",
      message: "denied",
      command: "git fetch",
      exitCode: 128,
      stderr: "fatal: Authentication failed\n",
    });
    expect(error).toBeInstanceOf(GitError);
    expect(error).toMatchObject({
      kind: "authFailed",
      exitCode: 128,
      detail: "fatal: Authentication failed",
    });
  });

  it.each([
    ["text", "text"],
    [new Error("boom"), "boom"],
    [undefined, "undefined"],
  ])("accepts %s", (input, message) => {
    expect(normalizeError(input)).toMatchObject({ kind: "unknown", message });
  });

  it("describes an unknown kind as a general error", async () => {
    await prepare({ language: "fr" });
    expect(describeError(new GitError({ kind: "brandNew" as "unknown", message: "x" })).title).toBe(
      "Git a signalé une erreur",
    );
  });

  it("is what a failed call throws", async () => {
    await prepare();
    await expect(call("does_not_exist")).rejects.toBeInstanceOf(GitError);
  });
});
