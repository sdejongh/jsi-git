import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateRepo, queryClient, repoKey, useRepoQuery } from "./queries";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** A backend whose answers hold what was on the disk when they were asked for, and come when told to. */
function slowDisk(content: string) {
  const disk = { content };
  const answers: (() => void)[] = [];
  const read = vi.fn(() => {
    const seen = disk.content;
    return new Promise<string>((resolve) => answers.push(() => resolve(seen)));
  });
  return { disk, read, answer: (index: number) => act(async () => answers[index]?.()) };
}

const show = (read: () => Promise<string>) =>
  renderHook(() => useRepoQuery("repo-1", "status", ["entries"], read), { wrapper });
const shows = (result: { current: { data: string | undefined } }, content: string) =>
  vi.waitFor(() => expect(result.current.data).toBe(content));
const key = repoKey("repo-1", "status", "entries");

describe("a change reported while a query is being read", () => {
  beforeEach(() => queryClient.clear());
  afterEach(() => queryClient.clear());

  it("is not lost when it is the first reading, as just after opening a repository", async () => {
    const { disk, read, answer } = slowDisk("clean");
    const { result } = show(read);
    disk.content = "new.txt";
    act(() => invalidateRepo("repo-1", ["status"]));
    await answer(0);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await answer(1);
    await shows(result, "new.txt");
    expect(result.current.fetchStatus).toBe("idle");
  });

  it("is read once more, however many there were", async () => {
    const { disk, read, answer } = slowDisk("clean");
    const { result } = show(read);
    for (const name of ["a.txt", "b.txt", "c.txt"]) {
      disk.content = name;
      act(() => invalidateRepo("repo-1", ["status"]));
    }
    await answer(0);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await answer(1);
    await shows(result, "c.txt");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("is not lost when the first reading fails", async () => {
    const read = vi.fn<() => Promise<string>>();
    let fail = () => {};
    read.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error("index.lock"));
        }),
    );
    read.mockResolvedValue("new.txt");
    const { result } = show(read);
    act(() => invalidateRepo("repo-1", ["status"]));
    await act(async () => fail());
    await shows(result, "new.txt");
  });

  it("does not start again a reading that the user stopped", async () => {
    const { read } = slowDisk("clean");
    show(read);
    act(() => invalidateRepo("repo-1", ["status"]));
    await act(() => queryClient.cancelQueries({ queryKey: key, exact: true }));
    await vi.waitFor(() => expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true));
    expect(read).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe("idle");
  });

  it("replaces a later reading, whose answer is too old", async () => {
    const { disk, read, answer } = slowDisk("clean");
    const { result } = show(read);
    await answer(0);
    act(() => invalidateRepo("repo-1", ["status"]));
    disk.content = "new.txt";
    act(() => invalidateRepo("repo-1", ["status"]));
    await answer(2);
    await answer(1);
    await shows(result, "new.txt");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("is remembered for a view that was left in the meantime", async () => {
    const { disk, read, answer } = slowDisk("clean");
    show(read).unmount();
    disk.content = "new.txt";
    invalidateRepo("repo-1", ["status"]);
    await answer(0);
    await vi.waitFor(() => expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true));
    const { result } = show(read);
    await answer(1);
    await shows(result, "new.txt");
  });
});
