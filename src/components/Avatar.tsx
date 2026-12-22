import { cn } from "./cn";

const laneBackgrounds = [
  "visual:bg-lane-1",
  "visual:bg-lane-2",
  "visual:bg-lane-3",
  "visual:bg-lane-4",
  "visual:bg-lane-5",
  "visual:bg-lane-6",
  "visual:bg-lane-7",
  "visual:bg-lane-8",
];

/** A stable index from 0 to 7 for a name, so a person or repository keeps its colour. */
export function laneIndexOf(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash % 8;
}

export function initialsOf(name: string): string {
  const words = name.split(/[\s._-]+/).filter(Boolean);
  const first = [...(words[0] ?? "?")][0] ?? "?";
  const second = words.length > 1 ? ([...(words.at(-1) ?? "")][0] ?? "") : ([...(words[0] ?? "")][1] ?? "");
  return (first + second).toLocaleUpperCase();
}

export interface AvatarProps {
  name: string;
  size?: number;
  /** Square tiles stand for repositories, circles for people. */
  shape?: "circle" | "square";
  className?: string;
}

/** Initials only: nothing is fetched from a remote avatar service. Coloured in Visual mode. */
export function Avatar({ name, size = 24, shape = "circle", className }: AvatarProps) {
  return (
    <span
      title={name}
      aria-hidden
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.4)) }}
      className={cn(
        "inline-flex shrink-0 items-center justify-center bg-accent-soft font-semibold text-accent-text leading-none",
        shape === "circle" ? "rounded-full" : "rounded-[28%]",
        "visual:text-lane-ink",
        laneBackgrounds[laneIndexOf(name)],
        className,
      )}
    >
      {initialsOf(name)}
    </span>
  );
}
