import { describe, expect, it } from "vitest";
import { activeFilters, keepsGraph, noFilters, toQuery } from "./query";
import { fileTree } from "./tree";

describe("history query", () => {
  it("asks for the whole history when nothing is filtered", () => {
    expect(toQuery(noFilters)).toEqual({ scope: { type: "all" }, order: "topological", filter: {} });
    expect(activeFilters(noFilters)).toEqual([]);
  });

  it("translates every filter", () => {
    const filters = {
      ...noFilters,
      text: " token ",
      author: "ines",
      since: "2026-01-02",
      until: "2026-01-02",
      path: "src/routes/",
      contentMode: "changedLines" as const,
      content: "fn check",
      branches: ["refs/heads/main"],
      firstParent: true,
      noMerges: true,
    };
    const { scope, filter } = toQuery(filters);
    expect(scope).toEqual({ type: "revisions", include: ["refs/heads/main"], exclude: [] });
    expect(filter).toMatchObject({
      message: "token",
      author: "ines",
      paths: ["src/routes"],
      content: { type: "changedLines", text: "fn check" },
      firstParent: true,
      merges: false,
    });
    // Both days are included.
    expect((filter?.until ?? 0) - (filter?.since ?? 0)).toBe(86_399);
    expect(activeFilters(filters).map((item) => item.key)).toHaveLength(9);
    expect(activeFilters(filters).find((item) => item.key === "branches")?.value).toBe("main");
  });

  it("knows which filters leave a graph, as git-core does", () => {
    expect(keepsGraph({})).toBe(true);
    expect(keepsGraph({ firstParent: true, caseSensitive: true })).toBe(true);
    expect(keepsGraph({ message: "x" })).toBe(false);
    expect(keepsGraph({ merges: false })).toBe(false);
  });

  it("builds a tree of files with single folders on one line", () => {
    const file = (path: string) => ({ path }) as Parameters<typeof fileTree>[0][number];
    const tree = fileTree([file("README.md"), file("src/a/one.rs"), file("src/a/two.rs")]);
    expect(tree.nodes.map((node) => tree.labels.get(node.key) ?? node.key)).toEqual(["src/a", "README.md"]);
    expect(tree.rows).toBe(4);
  });
});
