import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { LogRow } from "@/bindings/LogRow";
import type { RefLabel } from "@/bindings/RefLabel";
import type { StashEntry } from "@/bindings/StashEntry";
import { pushGraph, refLabel } from "@/ipc/mock/history";
import { renderInApp } from "@/test/app";
import { CommitGraph } from "./CommitGraph";
import { fitColumns } from "./columns";
import { GraphCell, graphWidth } from "./GraphCell";
import { childOf, graphItems, laneCount, parentOf } from "./layout";
import { groupRefs } from "./refs";

function history(commits: [string, string[], RefLabel[]?][], graph = true): LogRow[] {
  const state = { lanes: [], nextColor: 0 };
  return commits.map(([oid, parents, refs = []]) => {
    const person = { name: "Robin", email: "r@example.org", time: 1_700_000_000, utcOffset: 0 };
    return {
      commit: { oid, parents, refs, author: person, committer: person, subject: `subject ${oid}` },
      graph: graph ? pushGraph(state, oid, parents) : null,
    };
  });
}

const stash = (oid: string, base: string): StashEntry => ({
  index: 0,
  oid,
  base,
  message: "WIP",
  branch: "main",
  time: 1_700_000_000,
  hasUntracked: false,
});

// m merges x into b; both come from a.
const merged = history([
  ["m", ["b", "x"]],
  ["x", ["a"]],
  ["b", ["a"]],
  ["a", []],
]);

describe("graph layout", () => {
  it("lays the lanes out as git-core does", () => {
    expect(merged.map((row) => row.graph?.lane)).toEqual([0, 1, 0, 0]);
    expect(merged[0]?.graph?.outgoing.map((line) => line.lane)).toEqual([0, 1]);
    expect(merged[3]?.graph?.incoming.map((line) => line.lane)).toEqual([0, 1]);
  });

  it("puts a stash above its commit, on a free lane, with a dashed link", () => {
    const items = graphItems(merged, [stash("s", "b")]);
    expect(items.map((item) => item.oid)).toEqual(["m", "x", "s", "b", "a"]);
    const [, , entry, base] = items;
    expect(entry?.graph?.lane).toBe(2);
    expect(entry?.graph?.passing.map((line) => line.lane)).toEqual([0, 1]);
    expect(base?.graph?.incoming).toContainEqual(expect.objectContaining({ lane: 2, dashed: true }));
    expect(laneCount(items)).toBe(3);
  });

  it("leaves a stash out when its commit is not listed, or without a graph", () => {
    expect(graphItems(merged, [stash("s", "zzz")])).toHaveLength(4);
    expect(graphItems(history([["a", []]], false), [stash("s", "a")])).toHaveLength(1);
  });

  it("finds the parent and the child of a row", () => {
    const items = graphItems(merged);
    const positions = new Map(items.map((item, i) => [item.oid, i]));
    const at = (oid: string) => items[positions.get(oid) as number] as (typeof items)[number];
    expect(parentOf(positions, at("m"))).toBe("b");
    expect(childOf(items, positions, at("b"))).toBe("m");
    // x was only merged: its child is the merge.
    expect(childOf(items, positions, at("x"))).toBe("m");
    expect(childOf(items, positions, at("m"))).toBeNull();
  });

  it("draws the lanes beyond the width in one column, with a chevron", () => {
    expect(graphWidth(20, 10, 5)).toBe(68);
    const graph = { lane: 9, color: 1, incoming: [], outgoing: [], passing: [{ lane: 12, color: 2 }] };
    const { container } = render(
      <GraphCell
        graph={graph}
        shape="commit"
        isHead={false}
        height={26}
        laneWidth={10}
        maxLanes={5}
        width={68}
      />,
    );
    expect(container.querySelector("circle")).toBeNull();
    expect(container.querySelectorAll("path")).toHaveLength(2);
  });
});

describe("ref badges", () => {
  it("groups a branch with its remotes and puts HEAD first", () => {
    const groups = groupRefs([
      refLabel("tag", "v1"),
      refLabel("remoteBranch", "origin/main"),
      refLabel("localBranch", "other"),
      refLabel("localBranch", "main", true),
      refLabel("remoteBranch", "origin/topic/x"),
    ]);
    expect(groups.map((group) => [group.name, group.remotes])).toEqual([
      ["main", ["origin"]],
      ["other", []],
      ["origin/topic/x", []],
      ["v1", []],
    ]);
  });
});

describe("columns", () => {
  const none = { hidden: [], widths: {} };
  it("keeps every column when there is room", () => {
    expect(fitColumns(900, 60, "guided", none)).toMatchObject({ author: "full", hashWidth: 84 });
  });
  it("gives up the hash, then the author's name, then the author, then the date", () => {
    expect(fitColumns(700, 60, "compact", none)).toMatchObject({ author: "full", hashWidth: 72 });
    expect(fitColumns(580, 60, "compact", none)).toMatchObject({ author: "full", hashWidth: 0 });
    expect(fitColumns(420, 60, "compact", none)).toMatchObject({ author: "avatar", dateWidth: 50 });
    expect(fitColumns(300, 60, "compact", none)).toMatchObject({ author: "hidden", dateWidth: 0 });
  });
  it("respects what the user hid or resized", () => {
    const layout = fitColumns(900, 60, "guided", { hidden: ["author"], widths: { date: 120 } });
    expect(layout).toMatchObject({ author: "hidden", authorWidth: 0, dateWidth: 120 });
  });
});

describe("CommitGraph", () => {
  const rows = history([
    ["o", ["b", "x", "y"], [refLabel("localBranch", "main", true)]],
    ["x", ["a"]],
    ["y", ["a"]],
    ["b", ["a"]],
    ["a", []],
  ]);
  const props = { repoId: "repo-1", label: "History", selectedKeys: [], onSelectionChange: () => {} };

  it("says what a row is to screen readers", async () => {
    await renderInApp(<CommitGraph {...props} rows={rows} stashes={[stash("s", "a")]} />);
    const [first] = screen.getAllByRole("option");
    expect(first?.getAttribute("aria-label")).toMatch(/subject o, Robin, .*main, octopus merge of 3 parents/);
    expect(screen.getByRole("option", { name: "stash 0: WIP" })).toBeInTheDocument();
    expect(document.querySelector('[data-shape="octopus"]')).not.toBeNull();
  });

  it("asks for more rows near the end", async () => {
    const onLoadMore = vi.fn();
    await renderInApp(<CommitGraph {...props} rows={rows} hasMore onLoadMore={onLoadMore} />);
    expect(onLoadMore).toHaveBeenCalled();
  });

  it("lets a column be hidden", async () => {
    await renderInApp(<CommitGraph {...props} rows={rows} />);
    expect(screen.getByRole("separator", { name: "Resize the Date column" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Choose columns" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Date" }));
    expect(screen.queryByRole("separator", { name: "Resize the Date column" })).not.toBeInTheDocument();
  });
});
