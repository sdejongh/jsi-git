import type { LfsFile } from "@/bindings/LfsFile";
import type { LfsPattern } from "@/bindings/LfsPattern";

/** A line of the report of `git lfs migrate info`. */
export interface Weight {
  pattern: string;
  size: string;
  files: string;
}

/** The columns of the report. What git-lfs may change one day is shown as it is: null then. */
export function readReport(report: string): Weight[] | null {
  const lines = report.split("\n").filter((line) => line.trim() !== "");
  const weights = lines.flatMap((line) => {
    const [pattern = "", size = "", files = ""] = line.split("\t").map((cell) => cell.trim());
    return size && files ? [{ pattern, size, files }] : [];
  });
  return weights.length > 0 && weights.length === lines.length ? weights : null;
}

/** "a.psd b.psd, *.zip" as a list. A pattern with a space goes on its own line. */
export function readPatterns(typed: string): string[] {
  const lines = typed.split(/[\n,]/).map((line) => line.trim());
  return [...new Set(lines.filter(Boolean))];
}

/** `git lfs track` writes spaces so that `.gitattributes` keeps them. */
export const showPattern = (pattern: string): string => pattern.replaceAll("[[:space:]]", " ");

/** Git LFS only edits the `.gitattributes` at the root. */
export const canUntrack = ({ source, isExcluded }: LfsPattern): boolean =>
  source === ".gitattributes" && !isExcluded;

/** The pattern of all the files of the same kind: "*.psd" for "art/logo.psd". */
export function patternFor(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `*${name.slice(dot)}` : path;
}

export type FileState = "here" | "pointer" | "missing";
/** Its content is in the folder, was only downloaded, or is still on the server. */
export const stateOf = ({ isDownloaded, isCheckedOut }: LfsFile): FileState =>
  isCheckedOut ? "here" : isDownloaded ? "pointer" : "missing";
