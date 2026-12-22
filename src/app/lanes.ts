/** Lane colours by index, 0 to 7. Written out because Tailwind reads class names from the source. */
export const laneText = [
  "text-lane-1",
  "text-lane-2",
  "text-lane-3",
  "text-lane-4",
  "text-lane-5",
  "text-lane-6",
  "text-lane-7",
  "text-lane-8",
];

export function laneColor(index: number): string {
  return `var(--lane-${(index % 8) + 1})`;
}
