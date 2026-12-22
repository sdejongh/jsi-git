import type { ComponentType, ReactNode } from "react";

export type IconType = ComponentType<{ size?: number | string; className?: string; "aria-hidden"?: boolean }>;

/** One entry of a dropdown or context menu. Text is already translated. */
export type MenuEntry =
  | {
      type?: "item";
      id: string;
      label: string;
      icon?: IconType;
      /** Secondary text, such as the target of the action. */
      hint?: string;
      /** Shortcut binding, such as "mod+k". */
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      checked?: boolean;
      onSelect?: () => void;
      children?: MenuEntry[];
    }
  | { type: "separator"; id: string }
  | { type: "label"; id: string; label: ReactNode };
