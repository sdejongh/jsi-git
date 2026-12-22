import { act, renderHook } from "@testing-library/react";
import { useEffect } from "react";
import { expect, it } from "vitest";
import { useViewSelection, useWorkspace } from "@/stores/workspace";
import { usePruneSelection } from "./selection";

const selection = () => useWorkspace.getState().selections["repo/view"];

/** A list, as the views do it: it can be asked to select an item. */
const list = (keys: string[], asked?: string) =>
  renderHook(
    (props: { keys: string[]; asked: string | undefined }) => {
      const [, setSelected] = useViewSelection("repo", "view");
      useEffect(() => {
        if (props.asked) setSelected([props.asked]);
      }, [props.asked, setSelected]);
      usePruneSelection("repo", "view", props.keys);
    },
    { initialProps: { keys, asked } },
  );

it("drops what is gone, and keeps what is not there yet", () => {
  act(() => useWorkspace.getState().setSelection("repo", "view", ["a", "later"]));
  const { rerender } = list(["a", "b"]);
  rerender({ keys: ["b"], asked: undefined });
  expect(selection()).toEqual(["later"]);
});

it("keeps an item selected at the moment when the previous one goes", () => {
  act(() => useWorkspace.getState().setSelection("repo", "view", ["old"]));
  const { rerender } = list(["old"]);
  rerender({ keys: ["new"], asked: "new" });
  expect(selection()).toEqual(["new"]);
});
