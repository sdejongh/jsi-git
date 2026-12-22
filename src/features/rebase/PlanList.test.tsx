import { act, fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { RebaseCommit } from "@/bindings/RebaseCommit";
import { byOid, oidOf, type PlanItem, toItems } from "@/sequencer/plan";
import { renderInApp } from "@/test/app";
import { PlanList } from "./PlanList";

const person = { name: "Robin", email: "robin@example.org", time: 0, utcOffset: 0 };
const list = ["a", "b", "c", "d"].map((oid, i, all): RebaseCommit => {
  const subject = `Commit ${oid}`;
  const parents = [all[i - 1] ?? "onto"];
  return { commit: { oid, parents, author: person, committer: person, subject, refs: [] }, message: subject };
});
const commits = byOid(list);
const initial = toItems(
  list.map(({ commit }) => ({ type: "pick", commit: commit.oid })),
  list,
);

const onChange = vi.fn<(items: PlanItem[]) => void>();
const onUndo = vi.fn(() => true);

function Editor({ oldestFirst }: { oldestFirst: boolean }) {
  const [items, setItems] = useState<PlanItem[]>(initial);
  return (
    <PlanList
      items={items}
      commits={commits}
      onChange={(next) => {
        onChange(next);
        setItems(next);
      }}
      onUndo={onUndo}
      onRedo={() => true}
      canUndo
      canRedo
      problems={[]}
      oldestFirst={oldestFirst}
      label="Plan"
    />
  );
}

/** The plan in the order of git, such as "a b+ -c": b joins a, and c is left out. */
const plan = () =>
  (onChange.mock.lastCall?.[0] ?? initial)
    .map((item) => {
      if (item.kind !== "commit") return item.kind;
      const { action } = item;
      const mark = action === "squash" || action === "fixup" ? "+" : action === "edit" ? "!" : "";
      return `${action === "drop" ? "-" : ""}${oidOf(item)}${mark}`;
    })
    .join(" ");

async function open({ oldestFirst = true } = {}) {
  onChange.mockClear();
  onUndo.mockClear();
  await renderInApp(<Editor oldestFirst={oldestFirst} />);
  const element = screen.getByRole("listbox", { name: "Plan" });
  act(() => element.focus());
  return {
    element,
    press: (key: string, options = {}) => fireEvent.keyDown(element, { key, ...options }),
  };
}

describe("the plan with the keyboard", () => {
  it("selects the first commit on focus, and moves it", async () => {
    const { element, press } = await open();
    expect(within(element).getByRole("option", { selected: true })).toHaveTextContent("Commit a");
    press("ArrowDown", { altKey: true });
    expect(plan()).toBe("b a c d");
    expect(screen.getByText(/Commit a.*moved|moved.*Commit a/i)).toBeInTheDocument();
  });

  it("keeps the row that the first click chose", async () => {
    await renderInApp(<Editor oldestFirst />);
    // The click comes before the focus, as in WebKit.
    fireEvent.click(screen.getByRole("option", { name: /Commit c/ }));
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Commit c");
  });

  it("moves several commits at once", async () => {
    const { press } = await open();
    press("ArrowDown", { shiftKey: true });
    press("ArrowDown", { altKey: true });
    expect(plan()).toBe("c a b d");
    press("ArrowDown", { altKey: true });
    press("ArrowDown", { altKey: true });
    expect(plan()).toBe("c d a b");
  });

  it("follows the screen when the newest is first", async () => {
    const { press } = await open({ oldestFirst: false });
    // At the top is d. Down on the screen is earlier in the plan.
    press("ArrowDown", { altKey: true });
    expect(plan()).toBe("a b d c");
  });

  it("has the letters of git", async () => {
    const { press } = await open();
    press("ArrowDown");
    press("s");
    expect(plan()).toBe("a b+ c d");
    press("ArrowDown");
    press("e");
    press("ArrowDown");
    press("Delete");
    expect(plan()).toBe("a b+ c! -d");
    press("p");
    expect(plan()).toBe("a b+ c! d");
  });

  it("does not combine the first commit with nothing", async () => {
    const { press } = await open();
    press("a", { ctrlKey: true });
    press("f");
    expect(plan()).toBe("a+ b+ c+ d+");
  });

  it("keeps Ctrl+Z for itself: outside, it undoes an operation of git", async () => {
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    const { press } = await open();
    press("z", { ctrlKey: true });
    window.removeEventListener("keydown", outside);
    expect(onUndo).toHaveBeenCalledOnce();
    expect(outside).not.toHaveBeenCalled();
  });

  it("opens the message in place", async () => {
    const { press } = await open();
    press("Enter");
    expect(screen.getByRole("textbox")).toHaveValue("Commit a");
  });
});
