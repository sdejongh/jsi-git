import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderInApp } from "@/test/app";
import { VirtualList } from "./VirtualList";
import { type TreeNode, VirtualTree } from "./VirtualTree";

const fruits = ["Apple", "Banana", "Cherry", "Date", "Elderberry"];
const identity = (item: string) => item;

describe("VirtualList", () => {
  const setup = async () => {
    const onSelectionChange = vi.fn();
    const onActivate = vi.fn();
    const onSpace = vi.fn();
    await renderInApp(
      <VirtualList
        items={fruits}
        getKey={identity}
        getText={identity}
        renderRow={identity}
        label="Fruits"
        selectionMode="multiple"
        onSelectionChange={onSelectionChange}
        onActivate={onActivate}
        onSpace={onSpace}
        contextMenu={(items) => [{ id: "eat", label: `Eat ${items.join(", ")}` }]}
      />,
    );
    const list = screen.getByRole("listbox", { name: "Fruits" });
    list.focus();
    return { list, onSelectionChange, onActivate, onSpace };
  };
  const selected = () => screen.queryAllByRole("option", { selected: true }).map((row) => row.textContent);

  it("follows the keyboard", async () => {
    const { list, onActivate, onSpace } = await setup();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(selected()).toEqual(["Banana"]);
    expect(list.getAttribute("aria-activedescendant")).toBe(
      screen.getByRole("option", { name: "Banana" }).id,
    );
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect(selected()).toEqual(["Banana", "Cherry"]);
    await userEvent.keyboard(" ");
    expect(onSpace).toHaveBeenCalledWith(["Banana", "Cherry"]);
    await userEvent.keyboard("{Enter}");
    expect(onActivate).toHaveBeenCalledWith("Cherry");
    await userEvent.keyboard("{End}");
    expect(selected()).toEqual(["Elderberry"]);
    await userEvent.keyboard("{Control>}a{/Control}");
    expect(selected()).toHaveLength(5);
  });

  it("jumps to a row by typing its first letters", async () => {
    await setup();
    await userEvent.keyboard("da");
    expect(selected()).toEqual(["Date"]);
  });

  it("opens the menu for the selection from the keyboard and by right click", async () => {
    await setup();
    await userEvent.keyboard("{ArrowDown}{Shift>}{ArrowDown}{/Shift}{Shift>}{F10}{/Shift}");
    expect(await screen.findByRole("menuitem", { name: "Eat Apple, Banana" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await userEvent.pointer({ keys: "[MouseRight]", target: screen.getByRole("option", { name: "Date" }) });
    expect(await screen.findByRole("menuitem", { name: "Eat Date" })).toBeInTheDocument();
  });

  it("renders only the rows near the visible area", async () => {
    const many = Array.from({ length: 100_000 }, (_, i) => `Row ${i}`);
    await renderInApp(<VirtualList items={many} getKey={identity} renderRow={identity} label="Many" />);
    const count = within(screen.getByRole("listbox")).getAllByRole("option").length;
    expect(count).toBeGreaterThan(5);
    expect(count).toBeLessThan(60);
  });
});

describe("VirtualTree", () => {
  const nodes: TreeNode<string>[] = [
    { key: "src", data: "src", children: [{ key: "src/a.ts", data: "a.ts" }] },
    { key: "README", data: "README" },
  ];

  it("opens and closes branches with the arrow keys", async () => {
    await renderInApp(<VirtualTree nodes={nodes} renderRow={(node) => node.data} label="Files" />);
    screen.getByRole("tree").focus();
    const names = () => screen.getAllByRole("treeitem").map((row) => row.textContent);
    expect(names()).toEqual(["src", "README"]);
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    expect(names()).toEqual(["src", "a.ts", "README"]);
    expect(screen.getByRole("treeitem", { name: "a.ts" })).toHaveAttribute("aria-level", "2");
    await userEvent.keyboard("{ArrowRight}{ArrowLeft}");
    expect(screen.getByRole("treeitem", { name: "src" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowLeft}");
    expect(names()).toEqual(["src", "README"]);
  });
});
