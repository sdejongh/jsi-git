import { describe, expect, it } from "vitest";
import { emptySelection, retain, select, selectAll } from "./selection";

const keys = ["a", "b", "c", "d", "e"];
const picked = (state: { selected: ReadonlySet<string> }) => [...state.selected].sort().join("");

describe("selection", () => {
  it("replaces, toggles and extends", () => {
    let state = select(emptySelection, keys, "b");
    expect(picked(state)).toBe("b");
    state = select(state, keys, "d", { extend: true });
    expect(picked(state)).toBe("bcd");
    state = select(state, keys, "a", { extend: true });
    expect(picked(state)).toBe("ab");
    state = select(state, keys, "e", { toggle: true });
    expect(picked(state)).toBe("abe");
    state = select(state, keys, "a", { toggle: true });
    expect(picked(state)).toBe("be");
  });

  it("keeps a single row in single mode", () => {
    const state = select(select(emptySelection, keys, "a", {}, false), keys, "c", { extend: true }, false);
    expect(picked(state)).toBe("c");
  });

  it("forgets rows that disappeared", () => {
    const state = select(selectAll(emptySelection, keys), keys, "e", { toggle: true });
    const kept = retain(state, ["a", "b"]);
    expect(picked(kept)).toBe("ab");
    expect(kept.active).toBeNull();
    expect(retain(kept, ["a", "b"])).toBe(kept);
  });
});
