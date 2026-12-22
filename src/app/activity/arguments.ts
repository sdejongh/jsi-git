/**
 * Cuts text into words, with the quotes and backslashes of a shell, but without running one:
 * `$`, `*`, `|` and the like mean nothing. Null when a quote is not closed.
 */
export function splitWords(line: string): string[] | null {
  const args: string[] = [];
  let current: string | null = null;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i] as string;
    const next = line[i + 1];
    if (quote === null && /\s/.test(char)) {
      if (current !== null) args.push(current);
      current = null;
    } else if (char === quote) quote = null;
    else if (quote === null && (char === '"' || char === "'")) {
      quote = char;
      current ??= "";
    } else if (char === "\\" && next !== undefined && isEscaped(next, quote)) {
      current = (current ?? "") + next;
      i++;
    } else current = (current ?? "") + char;
  }
  if (quote !== null) return null;
  if (current !== null) args.push(current);
  return args;
}

/** The reverse, to show saved words. */
export function joinWords(words: readonly string[]): string {
  return words
    .map((word) => (word === "" || /[\s"']/.test(word) ? `"${word.replace(/["\\]/g, "\\$&")}"` : word))
    .join(" ");
}

/** The arguments of a git command line. */
export function splitArguments(line: string): string[] | null {
  const args = splitWords(line);
  // People type "git" out of habit.
  return args?.[0] === "git" ? args.slice(1) : args;
}

/** Other backslashes stay, so that a Windows path can be typed as it is. */
const isEscaped = (next: string, quote: string | null) =>
  quote === '"' ? next === '"' || next === "\\" : quote === null && /[\s"'\\]/.test(next);
