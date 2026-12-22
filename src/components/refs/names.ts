export type NameProblem = "invalid" | "taken" | "folder" | "parent";

/** The rules of `git check-ref-format`, and what a file system cannot hold: `a` next to `a/b`. */
export function nameProblem(name: string, taken: readonly string[]): NameProblem | null {
  const isInvalid =
    // biome-ignore lint/suspicious/noControlCharactersInRegex: git refuses them
    /[\u0000-\u0020\u007f~^:?*[\\]|\.\.|@\{|\/\/|\/$|^\/|\.$|^-/.test(name) ||
    name === "@" ||
    name === "HEAD" ||
    name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"));
  if (isInvalid) return "invalid";
  if (taken.includes(name)) return "taken";
  if (taken.some((other) => other.startsWith(`${name}/`))) return "folder";
  if (taken.some((other) => name.startsWith(`${other}/`))) return "parent";
  return null;
}

/** What people type for a branch often has spaces. */
export const suggestName = (text: string): string => text.replace(/\s+/g, "-");
