import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { clearDrafts, fromEditor, toEditor, useDraft } from "./drafts";

afterEach(() => act(clearDrafts));

it("keeps a text that is not saved after its editor is closed", () => {
  const first = renderHook(() => useDraft("a", "one\n"));
  act(() => first.result.current.change("two\n"));
  first.unmount();
  const second = renderHook(() => useDraft("a", "one\n"));
  expect(second.result.current).toMatchObject({ text: "two\n", isChanged: true });
  act(() => second.result.current.discard());
  expect(second.result.current).toMatchObject({ text: "one\n", isChanged: false });
});

it("gives a file back its line endings", () => {
  const saved = "a\r\nb\r\n";
  expect(fromEditor(`${toEditor(saved)}c\n`, saved)).toBe("a\r\nb\r\nc\r\n");
  expect(fromEditor("a\n", "b\n")).toBe("a\n");
});
