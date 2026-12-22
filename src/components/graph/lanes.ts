import type { GraphLine } from "@/bindings/GraphLine";
import type { GraphRow } from "@/bindings/GraphRow";
import type { GraphState } from "@/bindings/GraphState";

/**
 * `GraphState::push` of git-core, to draw a history that git does not have: a planned one, or that of the
 * mock. Adds a commit under the others and returns its row.
 */
export function pushGraph(state: GraphState, oid: string, parents: readonly string[]): GraphRow {
  const { lanes } = state;
  const line = (lane: number, color: number): GraphLine => ({ lane, color });
  const freeLane = () => {
    const free = lanes.indexOf(null);
    return free === -1 ? lanes.length : free;
  };
  const incoming: GraphLine[] = [];
  const passing: GraphLine[] = [];
  for (const [index, slot] of lanes.entries()) {
    if (!slot) continue;
    if (slot.oid === oid) {
      incoming.push(line(index, slot.color));
      lanes[index] = null;
    } else {
      passing.push(line(index, slot.color));
    }
  }
  const lane = incoming[0]?.lane ?? freeLane();
  const color = incoming[0]?.color ?? state.nextColor++;
  const outgoing: GraphLine[] = [];
  parents.forEach((parent, rank) => {
    if (parents.indexOf(parent) < rank) return;
    const existing = rank === 0 ? -1 : lanes.findIndex((slot) => slot?.oid === parent);
    if (existing !== -1) {
      outgoing.push(line(existing, (lanes[existing] as { color: number }).color));
      return;
    }
    const target = rank === 0 ? lane : freeLane();
    const used = rank === 0 ? color : state.nextColor++;
    while (lanes.length < target) lanes.push(null);
    lanes[target] = { oid: parent, color: used };
    outgoing.push(line(target, used));
  });
  while (lanes.length > 0 && !lanes.at(-1)) lanes.pop();
  return { lane, color, incoming, outgoing, passing };
}
