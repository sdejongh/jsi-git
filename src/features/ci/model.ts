import type { CiRun } from "@/bindings/forge/CiRun";
import type { CiState } from "@/bindings/forge/CiState";

/** What matters most first: one failure is what people must see. */
const order: CiState[] = [
  "failure",
  "running",
  "pending",
  "manual",
  "cancelled",
  "unknown",
  "success",
  "neutral",
  "skipped",
];

export const worst = (states: readonly CiState[]): CiState | null =>
  order.find((state) => states.includes(state)) ?? null;

/** The state of each commit, from its last run of each workflow. Runs come newest first. */
export function statesOf(runs: readonly CiRun[]): Map<string, CiState> {
  const last = new Map<string, Map<string, CiState>>();
  for (const { sha, name, event, state } of runs) {
    const ofCommit = last.get(sha) ?? new Map<string, CiState>();
    last.set(sha, ofCommit);
    const key = `${name}/${event}`;
    if (!ofCommit.has(key)) ofCommit.set(key, state);
  }
  return new Map(
    [...last].flatMap(([sha, states]) => {
      const state = worst([...states.values()]);
      return state ? [[sha, state] as const] : [];
    }),
  );
}
