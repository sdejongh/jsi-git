import { useEffect } from "react";
import { executeCommand, getAppContext, navigate } from "@/extensions/actions";
import { getRegistry } from "@/extensions/registry";
import { allViews } from "../nav/views";
import { matchesBinding, parseBinding } from "./bindings";

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "INPUT")
  );
}

/** Text fields keep their own keys: plain characters, and the usual editing shortcuts. */
const editingKeys = new Set(["z", "a", "c", "v", "x", "y"]);

/** Runs the command or view bound to a key. A shortcut limited to the current view wins over a general one. */
export function handleShortcut(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.repeat) return;
  // A dialog or an open menu owns the keyboard.
  if (document.querySelector("[role=dialog],[role=alertdialog],[role=menu]")) return;
  const ctx = getAppContext();
  const commands = getRegistry().commands.filter((command) => {
    if (!command.shortcut || !matchesBinding(event, command.shortcut)) return false;
    if (isTyping(event.target)) {
      const { mod, key } = parseBinding(command.shortcut);
      if (!mod || editingKeys.has(key)) return false;
    }
    return !(command.scope === "repo" && command.view && command.view !== ctx.viewId);
  });
  const command = commands.find((item) => item.scope === "repo" && item.view) ?? commands[0];
  if (command) {
    event.preventDefault();
    void executeCommand(command, ctx);
    return;
  }
  const view = ctx.repo && allViews().find(({ shortcut }) => shortcut && matchesBinding(event, shortcut));
  if (view) {
    event.preventDefault();
    navigate(view.id);
  }
}

export function useShortcuts(): void {
  useEffect(() => {
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);
}
