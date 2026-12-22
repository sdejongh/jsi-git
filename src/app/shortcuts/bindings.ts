import i18n from "i18next";

/**
 * A binding is written "mod+shift+k". "mod" is Ctrl, or Cmd on macOS. Letters and named keys follow the
 * character typed; digits follow the physical key, because AZERTY types digits with Shift.
 */
export interface ParsedBinding {
  mod: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

const isMac = /Mac/.test(navigator.platform);

export function parseBinding(binding: string): ParsedBinding {
  const parts = binding.toLowerCase().split("+");
  const key = parts.at(-1) || "+";
  return { mod: parts.includes("mod"), shift: parts.includes("shift"), alt: parts.includes("alt"), key };
}

export function matchesBinding(event: KeyboardEvent, binding: string): boolean {
  const wanted = parseBinding(binding);
  const mod = isMac ? event.metaKey : event.ctrlKey;
  if (mod !== wanted.mod || event.altKey !== wanted.alt) return false;
  if (/^\d$/.test(wanted.key)) return event.code === `Digit${wanted.key}` && event.shiftKey === wanted.shift;
  if (event.key.toLowerCase() !== wanted.key) return false;
  // Whether "?" or "," needs Shift depends on the keyboard layout.
  const isSymbol = wanted.key.length === 1 && !/[a-z]/.test(wanted.key);
  return isSymbol || event.shiftKey === wanted.shift;
}

const keyNames: Record<string, string> = {
  enter: "↵",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
};

/** The binding as printed in menus, with key names in the current language ("Maj" in French). */
export function formatBinding(binding: string): string {
  const { mod, shift, alt, key } = parseBinding(binding);
  const named = i18n.exists(`components:keys.${key}`) ? i18n.t(`components:keys.${key}`) : keyNames[key];
  return [
    mod && (isMac ? "⌘" : i18n.t("components:keys.ctrl")),
    alt && (isMac ? "⌥" : i18n.t("components:keys.alt")),
    shift && i18n.t("components:keys.shift"),
    named ?? key.toUpperCase(),
  ]
    .filter(Boolean)
    .join(isMac ? "" : "+");
}
