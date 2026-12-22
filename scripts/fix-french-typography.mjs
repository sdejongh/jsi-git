// Applies French typography to src/locales/fr: curly apostrophes and non-breaking spaces before double
// punctuation. Write the texts with ordinary spaces and quotes, then run `npm run i18n:fix`.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const folder = new URL("../src/locales/fr/", import.meta.url);
const NNBSP = "\u202f";
const NBSP = "\u00a0";

function fix(text) {
  // Leave {{placeholders}} alone.
  return text
    .split(/(\{\{.*?\}\})/)
    .map((part) =>
      part.startsWith("{{")
        ? part
        : part
            .replace(/(\p{L})'/gu, "$1’")
            .replace(/[ \u00a0\u202f]*([;!?])(?=$|[\s»)…])/g, `${NNBSP}$1`)
            .replace(/[ \u00a0\u202f]+:/g, `${NBSP}:`)
            .replace(/«[ \u00a0\u202f]*/g, `«${NBSP}`)
            .replace(/[ \u00a0\u202f]*»/g, `${NBSP}»`)
            .replace(/\.\.\./g, "…"),
    )
    .join("");
}

function walk(value) {
  if (typeof value === "string") return fix(value);
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, walk(child)]));
}

for (const file of readdirSync(folder).filter((name) => name.endsWith(".json"))) {
  const url = new URL(file, folder);
  const before = readFileSync(url, "utf8");
  const after = `${JSON.stringify(walk(JSON.parse(before)), null, 2)}\n`;
  if (after !== before) {
    writeFileSync(url, after);
    console.log(`fixed ${file}`);
  }
}
