import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/styles/tokens.css", "utf8");

type Rgb = [number, number, number];

/** Converts oklch() to linear sRGB, clamped to the gamut as a browser would for an sRGB screen. */
function oklchToLinear(l: number, c: number, h: number): Rgb {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return [
    clamp(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    clamp(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    clamp(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  ];
}

const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function readTheme(mode: string, theme: string): Map<string, number> {
  const start = css.indexOf(`[data-mode="${mode}"][data-theme="${theme}"] {`);
  const block = css.slice(start, css.indexOf("\n}", start));
  const tokens = new Map<string, number>();
  for (const m of block.matchAll(/--([\w-]+): oklch\(([\d.]+) ([\d.]+) ([\d.]+)\);/g)) {
    tokens.set(m[1] as string, luminance(oklchToLinear(Number(m[2]), Number(m[3]), Number(m[4]))));
  }
  return tokens;
}

const surfaces = ["canvas", "surface", "raised", "sunken", "hover", "selected"];
const textPairs: [string, string][] = [
  ...surfaces.flatMap((s) => [["fg", s] as [string, string], ["fg-muted", s] as [string, string]]),
  ...["canvas", "surface", "raised", "sunken", "hover"].map((s) => ["fg-subtle", s] as [string, string]),
  ["accent-fg", "accent"],
  ["accent-fg", "accent-hover"],
  ["accent-text", "surface"],
  ["accent-text", "canvas"],
  ["accent-text", "accent-soft"],
  ["accent-text", "selected"],
  ["danger-fg", "danger"],
  ["danger-fg", "danger-hover"],
  ["danger", "surface"],
  ["chrome-fg", "chrome"],
  ["chrome-fg", "chrome-hover"],
  ["chrome-fg", "chrome-active"],
  ["chrome-muted", "chrome"],
  ["chrome-muted", "chrome-hover"],
  ["chrome-muted", "chrome-active"],
  ...["added", "removed", "modified", "renamed", "conflict"].flatMap((s) => [
    [s, "surface"] as [string, string],
    [s, `${s}-soft`] as [string, string],
    ["fg", `${s}-soft`] as [string, string],
  ]),
  ["fg", "accent-soft"],
  ["fg", "added-strong"],
  ["fg", "removed-strong"],
  // Code in a diff, whose lines and words have their own backgrounds.
  ...["keyword", "string", "number", "function", "type", "property", "meta", "comment"].flatMap((token) =>
    ["surface", "added-soft", "added-strong", "removed-soft", "removed-strong"].map(
      (s) => [`syn-${token}`, s] as [string, string],
    ),
  ),
];
const graphicPairs: [string, string][] = [
  ["line-control", "surface"],
  ["line-control", "raised"],
  ["focus", "surface"],
  ["focus", "canvas"],
  ["focus", "chrome"],
  ...Array.from({ length: 8 }, (_, i) => [`lane-${i + 1}`, "surface"] as [string, string]),
];

describe.each(["guided", "compact", "visual"])("%s", (mode) => {
  it.each(["light", "dark"])("%s theme meets WCAG AA contrast", (theme) => {
    const tokens = readTheme(mode, theme);
    const failures: string[] = [];
    const check = (pairs: [string, string][], minimum: number) => {
      for (const [fg, bg] of pairs) {
        const a = tokens.get(fg);
        const b = tokens.get(bg);
        if (a === undefined || b === undefined) failures.push(`missing token: ${fg} or ${bg}`);
        else if (contrast(a, b) < minimum) {
          failures.push(`${fg} on ${bg}: ${contrast(a, b).toFixed(2)} < ${minimum}`);
        }
      }
    };
    check(textPairs, 4.5);
    if (mode === "visual") {
      check(
        Array.from({ length: 8 }, (_, i) => ["lane-ink", `lane-${i + 1}`]),
        4.5,
      );
    }
    check(graphicPairs, 3);
    expect(failures).toEqual([]);
  });
});
