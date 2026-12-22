import type { DiffSides } from "@/bindings/DiffSides";
import type { ContextRange } from "./types";

/** Takes hidden lines from the new version of the file, for `onReadContext`. Throws if it is not text. */
export function readContextFrom(sides: DiffSides | null, { newStart, count }: ContextRange): string[] {
  const data = sides?.new?.data;
  if (data?.type !== "text") throw new Error("The new version of the file is not text");
  const lines = data.text.split("\n");
  // What follows the last line break is not a line.
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(newStart - 1, newStart - 1 + count).map((line) => line.replace(/\r$/, ""));
}
