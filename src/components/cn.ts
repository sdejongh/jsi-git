import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const merge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ["control", "panel", "row"],
      shadow: ["raised"],
      spacing: [
        "row",
        "control",
        "control-sm",
        "control-lg",
        "header",
        "tabbar",
        "panel-head",
        "pad",
        "icon",
      ],
    },
  },
});

/** Joins class names; a later Tailwind utility replaces an earlier conflicting one. */
export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
