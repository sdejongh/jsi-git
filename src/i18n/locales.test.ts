import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Texts = Map<string, string>;

function readTexts(language: string): Texts {
  const texts: Texts = new Map();
  const walk = (value: unknown, path: string) => {
    if (typeof value === "string") texts.set(path, value);
    else {
      for (const [key, child] of Object.entries(value as object)) {
        walk(child, path.endsWith(":") ? path + key : `${path}.${key}`);
      }
    }
  };
  const folder = `src/locales/${language}`;
  for (const file of readdirSync(folder)) {
    walk(JSON.parse(readFileSync(`${folder}/${file}`, "utf8")), `${file.replace(".json", "")}:`);
  }
  return texts;
}

const en = readTexts("en");
const fr = readTexts("fr");
const withoutPlural = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, "");
const baseKeys = (texts: Texts) => new Set([...texts.keys()].map(withoutPlural));
const variables = (text: string) => [...text.matchAll(/\{\{\s*(\w+)/g)].map((m) => m[1]).sort();

describe("translations", () => {
  it("has the same keys in both languages", () => {
    const enKeys = baseKeys(en);
    const frKeys = baseKeys(fr);
    expect({
      missingInFrench: [...enKeys].filter((key) => !frKeys.has(key)),
      missingInEnglish: [...frKeys].filter((key) => !enKeys.has(key)),
    }).toEqual({ missingInFrench: [], missingInEnglish: [] });
  });

  it.each([
    ["en", en, ["one", "other"]],
    // "many" is used by Intl from one million on.
    ["fr", fr, ["one", "many", "other"]],
  ] as const)("has every plural form in %s", (_, texts, forms) => {
    const plural = [...texts.keys()].filter((key) => /_(one|many|other)$/.test(key)).map(withoutPlural);
    const missing = [...new Set(plural)].flatMap((key) =>
      forms.map((form) => `${key}_${form}`).filter((form) => !texts.has(form)),
    );
    expect(missing).toEqual([]);
  });

  it("uses the same variables in both languages", () => {
    const different = [...en].filter(([key, text]) => {
      const other = fr.get(key);
      return other !== undefined && variables(text).join() !== variables(other).join();
    });
    expect(different.map(([key]) => key)).toEqual([]);
  });

  it("has no empty text", () => {
    expect([...en, ...fr].filter(([, text]) => text.trim() === "").map(([key]) => key)).toEqual([]);
  });

  it("follows French typography (run `npm run i18n:fix`)", () => {
    const wrong = [...fr].filter(([, text]) => {
      const plain = text.replace(/\{\{.*?\}\}/g, "x");
      return (
        /\p{L}'/u.test(plain) ||
        /\.\.\./.test(plain) ||
        /[^\u202f\u00a0][;!?](?=$|[\s»)…])/.test(plain) ||
        / [:»]/.test(plain) ||
        /« /.test(plain)
      );
    });
    expect(wrong.map(([key, text]) => `${key}: ${text}`)).toEqual([]);
  });
});

describe("keys used in the source", () => {
  const known = new Set([...baseKeys(en)]);
  const namespaces = new Set([...en.keys()].map((key) => key.slice(0, key.indexOf(":"))));
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.startsWith("bindings/"));

  it("all exist", () => {
    const missing: string[] = [];
    for (const file of files) {
      const source = readFileSync(`src/${file}`, "utf8");
      // Complete keys, such as "history:title", anywhere.
      for (const match of source.matchAll(/["'`]([a-z][\w-]*):([A-Za-z][\w-]*(?:\.[\w-]+)*)["'`]/g)) {
        const [, namespace = "", key = ""] = match;
        // An event of the backend.
        if (key === "changed") continue;
        if (namespaces.has(namespace) && !known.has(`${namespace}:${key}`)) {
          missing.push(`${file}: ${namespace}:${key}`);
        }
      }
      // Short keys, in files that use a single namespace.
      const used = new Set([...source.matchAll(/useTranslation\("([\w-]+)"\)/g)].map((match) => match[1]));
      if (used.size !== 1) continue;
      const [namespace] = used;
      for (const match of source.matchAll(/\bt\(\s*"([\w.-]+)"/g)) {
        if (!known.has(`${namespace}:${match[1]}`)) missing.push(`${file}: ${namespace}:${match[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
