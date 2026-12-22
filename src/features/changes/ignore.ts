import type { IgnoreFile } from "@/bindings/IgnoreFile";
import type { RepoPath } from "@/bindings/RepoPath";

export type IgnoreScope = "file" | "extension" | "folder";
export type IgnorePlace = "shared" | "folder" | "exclude" | "global";

/** Special characters of ignore files, written so that they only stand for themselves. */
function literal(text: string): string {
  return text
    .replace(/[\\*?[]/g, "\\$&")
    .replace(/[\r\n\0]/g, "?")
    .replace(/ +$/, (spaces) => "\\ ".repeat(spaces.length));
}

const nameOf = (path: RepoPath) => path.replace(/\/$/, "").split("/").at(-1) ?? path;

/** "json" for "data/cities.json"; null for "Makefile", ".env" and folders. */
export function extensionOf(path: RepoPath): string | null {
  if (path.endsWith("/")) return null;
  const name = nameOf(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1) : null;
}

/** "src/lib/" for "src/lib/money.ts", the folder itself for a folder, null at the root. */
export function folderOf(path: RepoPath): string | null {
  if (path.endsWith("/")) return path;
  const slash = path.lastIndexOf("/");
  return slash === -1 ? null : path.slice(0, slash + 1);
}

/** The folder whose .gitignore is used for "folder". It cannot be the one that is ignored. */
export function ignoreFolder(path: RepoPath): string | null {
  const parent = path.replace(/\/$/, "");
  const slash = parent.lastIndexOf("/");
  return slash === -1 ? null : parent.slice(0, slash);
}

/** The rule to write. Rules of a .gitignore are relative to its folder. */
export function patternFor(path: RepoPath, scope: IgnoreScope, place: IgnorePlace): string {
  if (scope === "extension") return `*.${literal(extensionOf(path) ?? "")}`;
  const target = scope === "folder" ? (folderOf(path) ?? path) : path;
  const base = place === "folder" ? `${ignoreFolder(path) ?? ""}/` : "";
  const relative = target.startsWith(base) ? target.slice(base.length) : target;
  // A rule for every repository cannot start from the root of this one.
  if (place === "global") {
    // At the start of a rule, "#" is a comment and "!" an exception.
    return literal(nameOf(target)).replace(/^[#!]/, "\\$&") + (target.endsWith("/") ? "/" : "");
  }
  return `/${literal(relative)}`;
}

export function ignoreFileFor(path: RepoPath, place: IgnorePlace): IgnoreFile {
  switch (place) {
    case "shared":
      return { type: "gitignore" };
    case "folder":
      return { type: "gitignore", directory: ignoreFolder(path) ?? undefined } as IgnoreFile;
    case "exclude":
      return { type: "exclude" };
    case "global":
      return { type: "global" };
  }
}
