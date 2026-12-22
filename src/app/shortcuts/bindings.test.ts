import { describe, expect, it } from "vitest";
import { prepare } from "@/test/app";
import { formatBinding, matchesBinding } from "./bindings";

const press = (key: string, init: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key, ...init });

describe("bindings", () => {
  it("needs exactly the modifiers it names", () => {
    expect(matchesBinding(press("k", { ctrlKey: true }), "mod+k")).toBe(true);
    expect(matchesBinding(press("K", { ctrlKey: true, shiftKey: true }), "mod+k")).toBe(false);
    expect(matchesBinding(press("K", { ctrlKey: true, shiftKey: true }), "mod+shift+k")).toBe(true);
    expect(matchesBinding(press("k"), "mod+k")).toBe(false);
  });

  it("follows the physical key for digits, as on an AZERTY keyboard", () => {
    expect(matchesBinding(press("&", { code: "Digit1", ctrlKey: true }), "mod+1")).toBe(true);
  });

  it("accepts a symbol with or without Shift, depending on the layout", () => {
    expect(matchesBinding(press("?", { shiftKey: true }), "?")).toBe(true);
    expect(matchesBinding(press("?"), "?")).toBe(true);
  });

  it("is written in the current language", async () => {
    await prepare({ language: "fr" });
    expect(formatBinding("mod+shift+t")).toBe("Ctrl+Maj+T");
    await prepare({ language: "en" });
    expect(formatBinding("mod+shift+t")).toBe("Ctrl+Shift+T");
  });
});
