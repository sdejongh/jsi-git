/** What the graph draws, computed from the data of the backend. Pure, so it can be tested. */
import type { GraphLine } from "@/bindings/GraphLine";
import type { GraphRow } from "@/bindings/GraphRow";
import type { LogRow } from "@/bindings/LogRow";
import type { StashEntry } from "@/bindings/StashEntry";

export interface DrawnLine extends GraphLine {
  /** Leads to a stash, which is not part of the history. */
  dashed?: boolean;
}

export interface DrawnRow extends Omit<GraphRow, "incoming" | "outgoing" | "passing"> {
  incoming: DrawnLine[];
  outgoing: DrawnLine[];
  passing: DrawnLine[];
}

export type GraphItem =
  | { kind: "commit"; oid: string; row: LogRow; graph: DrawnRow | null }
  | { kind: "stash"; oid: string; stash: StashEntry; graph: DrawnRow | null };

/**
 * The rows to list. A stash is not in the log: it gets a row of its own right above the commit it was made
 * on, linked to it by a dashed line on a free lane. Stashes whose commit is not loaded are left out.
 */
export function graphItems(rows: readonly LogRow[], stashes: readonly StashEntry[] = []): GraphItem[] {
  const byBase = new Map<string, StashEntry[]>();
  for (const stash of stashes) byBase.set(stash.base, [...(byBase.get(stash.base) ?? []), stash]);
  const items: GraphItem[] = [];
  for (const row of rows) {
    const { oid } = row.commit;
    const own = row.graph ? byBase.get(oid) : undefined;
    if (!own || !row.graph) {
      items.push({ kind: "commit", oid, row, graph: row.graph });
      continue;
    }
    const top: DrawnLine[] = [...row.graph.incoming, ...row.graph.passing];
    const taken = new Set([row.graph.lane, ...top.map((line) => line.lane)]);
    const above: DrawnLine[] = [];
    for (const stash of own) {
      let lane = 0;
      while (taken.has(lane)) lane++;
      taken.add(lane);
      const link: DrawnLine = { lane, color: row.graph.color, dashed: true };
      items.push({
        kind: "stash",
        oid: stash.oid,
        stash,
        graph: {
          lane,
          color: row.graph.color,
          incoming: [],
          outgoing: [link],
          passing: [...top, ...above],
        },
      });
      above.push(link);
    }
    items.push({
      kind: "commit",
      oid,
      row,
      graph: { ...row.graph, incoming: [...row.graph.incoming, ...above] },
    });
  }
  return items;
}

/** How many lanes the rows use. */
export function laneCount(items: readonly GraphItem[]): number {
  let last = -1;
  for (const { graph } of items) {
    if (!graph) continue;
    if (graph.lane > last) last = graph.lane;
    for (const list of [graph.incoming, graph.outgoing, graph.passing]) {
      for (const line of list) if (line.lane > last) last = line.lane;
    }
  }
  return last + 1;
}

/** The row of the first parent that is listed. */
export function parentOf(positions: ReadonlyMap<string, number>, item: GraphItem) {
  const parents = item.kind === "stash" ? [item.stash.base] : item.row.commit.parents;
  return parents.find((oid) => positions.has(oid)) ?? null;
}

/** The nearest child above: one that continues this branch if there is one, else one that merged it. */
export function childOf(items: readonly GraphItem[], positions: Map<string, number>, item: GraphItem) {
  let merged: string | null = null;
  for (let i = (positions.get(item.oid) ?? 0) - 1; i >= 0; i--) {
    const above = items[i];
    if (above?.kind !== "commit") continue;
    const { parents } = above.row.commit;
    if (parents[0] === item.oid) return above.oid;
    if (merged === null && parents.includes(item.oid)) merged = above.oid;
  }
  return merged;
}
