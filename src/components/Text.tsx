import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "./cn";
import { displayPath } from "./path";

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3600],
  ["minute", 60],
];

/*
 * Building an Intl formatter is slow, and a virtualised list renders a date in every row as it scrolls:
 * each one is built once.
 */
const formatters = new Map<string, unknown>();
function cached<T>(key: string, create: () => T): T {
  let formatter = formatters.get(key) as T | undefined;
  if (formatter === undefined) {
    formatter = create();
    formatters.set(key, formatter);
  }
  return formatter;
}

/** "3 hours ago", or "3h" in the short form for columns, where "ago" goes without saying. */
export function formatRelative(date: Date, now: number, language: string, short = false): string {
  const seconds = Math.round((date.getTime() - now) / 1000);
  const [unit, size] = units.find(([, length]) => Math.abs(seconds) >= length) ?? ["minute", 60];
  const amount = Math.trunc(seconds / size);
  if (short) {
    // Narrow is "3h" in English, but in French it drops the space that typography asks for.
    const unitDisplay = language.startsWith("en") ? "narrow" : "short";
    const number = cached(
      `n/${language}/${unit}`,
      () => new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay }),
    );
    return number.format(Math.abs(amount));
  }
  const format = cached(`r/${language}`, () => new Intl.RelativeTimeFormat(language, { numeric: "auto" }));
  return amount === 0 ? format.format(0, "second") : format.format(amount, unit);
}

/** "3 hours ago", with the full date as a tooltip. Refreshes every minute. */
export function RelativeTime({
  value,
  short,
  className,
}: {
  /** Milliseconds since the Unix epoch. Git gives seconds: multiply them. */
  value: number;
  short?: boolean;
  className?: string;
}) {
  const { i18n } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const date = new Date(value);
  const full = cached(
    `d/${i18n.language}`,
    () => new Intl.DateTimeFormat(i18n.language, { dateStyle: "full", timeStyle: "medium" }),
  );
  return (
    <time
      dateTime={date.toISOString()}
      title={full.format(date)}
      className={cn("whitespace-nowrap", className)}
    >
      {formatRelative(date, now, i18n.language, short)}
    </time>
  );
}

/** An abbreviated commit id. The full one is in the tooltip. */
export function Sha({ value, className }: { value: string; className?: string }) {
  return (
    <code title={value} className={cn("select-text text-muted", className)}>
      {value.slice(0, 8)}
    </code>
  );
}

/** A path that keeps its file name readable: the folder is cut first. Takes the path as git-core gives it. */
export function FilePath({ path: raw, className }: { path: string; className?: string }) {
  const path = displayPath(raw);
  const slash = path.lastIndexOf("/", path.length - 2);
  return (
    <span title={path} className={cn("flex min-w-0 items-baseline gap-2", className)}>
      <span className="max-w-full shrink-0 truncate">{path.slice(slash + 1)}</span>
      {slash > 0 && (
        <span className="min-w-0 flex-1 truncate text-sm text-subtle">{path.slice(0, slash)}</span>
      )}
    </span>
  );
}
