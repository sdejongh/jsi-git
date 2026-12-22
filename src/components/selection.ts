/** Selection rules shared by lists and trees. Pure, so they can be tested without rendering. */

export interface SelectionState {
  /** Selected keys. */
  selected: ReadonlySet<string>;
  /** Row that has the keyboard focus. */
  active: string | null;
  /** Fixed end of a Shift range. */
  anchor: string | null;
}

export const emptySelection: SelectionState = { selected: new Set(), active: null, anchor: null };

export interface SelectModifiers {
  /** Ctrl, or Cmd on macOS: adds or removes one row. */
  toggle?: boolean;
  /** Shift: selects everything from the anchor. */
  extend?: boolean;
}

function range(keys: readonly string[], from: string, to: string): string[] {
  const a = keys.indexOf(from);
  const b = keys.indexOf(to);
  if (a === -1 || b === -1) return [to];
  return keys.slice(Math.min(a, b), Math.max(a, b) + 1);
}

export function select(
  state: SelectionState,
  keys: readonly string[],
  key: string,
  { toggle, extend }: SelectModifiers = {},
  multiple = true,
): SelectionState {
  if (!multiple) return { selected: new Set([key]), active: key, anchor: key };
  if (extend) {
    const anchor = state.anchor ?? state.active ?? key;
    const added = range(keys, anchor, key);
    return { selected: new Set(toggle ? [...state.selected, ...added] : added), active: key, anchor };
  }
  if (toggle) {
    const selected = new Set(state.selected);
    if (!selected.delete(key)) selected.add(key);
    return { selected, active: key, anchor: key };
  }
  return { selected: new Set([key]), active: key, anchor: key };
}

/** Moves the focus without selecting, for Ctrl with the arrow keys. */
export function moveActive(state: SelectionState, key: string): SelectionState {
  return { ...state, active: key };
}

export function selectAll(state: SelectionState, keys: readonly string[]): SelectionState {
  return { ...state, selected: new Set(keys) };
}

/** Drops keys that no longer exist, for example after a refresh. Returns the same object when nothing changed. */
export function retain(
  state: SelectionState,
  keys: readonly string[] | ReadonlyMap<string, unknown>,
): SelectionState {
  if (state.selected.size === 0 && state.active === null && state.anchor === null) return state;
  // A map is taken as is: rebuilding a set of 100,000 keys on every click would show.
  const known: { has: (key: string) => boolean } = "has" in keys ? keys : new Set(keys);
  const selected = [...state.selected].filter((key) => known.has(key));
  const active = state.active !== null && known.has(state.active) ? state.active : null;
  const anchor = state.anchor !== null && known.has(state.anchor) ? state.anchor : null;
  if (selected.length === state.selected.size && active === state.active && anchor === state.anchor)
    return state;
  return { selected: new Set(selected), active, anchor };
}
