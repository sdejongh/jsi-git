import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import type { LanguageSetting } from "@/stores/settings";

/** A key with its namespace, such as "history:title". Used wherever text is declared as data. */
export type I18nKey = `${string}:${string}`;

export const languages = ["en", "fr"] as const;
export type Language = (typeof languages)[number];

const files = import.meta.glob<Record<string, unknown>>("/src/locales/*/*.json", { import: "default" });

/** Every file name in src/locales/en is a namespace. */
export const namespaces = Object.keys(files)
  .filter((path) => path.startsWith("/src/locales/en/"))
  .map(namespaceOf);

function namespaceOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1, -".json".length);
}

export function resolveLanguage(setting: LanguageSetting, preferred = navigator.languages): Language {
  if (setting !== "system") return setting;
  const known = preferred.map((tag) => tag.slice(0, 2).toLowerCase());
  return known.find((tag): tag is Language => (languages as readonly string[]).includes(tag)) ?? "en";
}

async function load(language: Language): Promise<void> {
  const own = Object.entries(files).filter(([path]) => path.startsWith(`/src/locales/${language}/`));
  await Promise.all(
    own.map(async ([path, read]) => {
      i18n.addResourceBundle(language, namespaceOf(path), await read(), true, true);
    }),
  );
}

/** Loads the texts of the language and English, which replaces any missing translation. */
export async function startI18n(setting: LanguageSetting): Promise<void> {
  const language = resolveLanguage(setting);
  await i18n.use(initReactI18next).init({
    lng: language,
    fallbackLng: "en",
    supportedLngs: [...languages],
    ns: namespaces,
    defaultNS: "components",
    resources: {},
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  });
  await Promise.all([...new Set<Language>(["en", language])].map(load));
  document.documentElement.lang = language;
}

export async function changeLanguage(setting: LanguageSetting): Promise<void> {
  const language = resolveLanguage(setting);
  if (language === i18n.language) return;
  await load(language);
  await i18n.changeLanguage(language);
  document.documentElement.lang = language;
}

/** The text of a key made from data of the backend, or another text when there is none for that value. */
export function translateOr(key: string, fallback: I18nKey): string {
  return i18n.t(i18n.exists(key) ? key : fallback, "");
}
