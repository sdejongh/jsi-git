export interface DiffLine {
  id: number;
  type: "hunk" | "context" | "added" | "removed";
  oldNumber: number | null;
  newNumber: number | null;
  text: string;
}

/** Numbers the lines of a unified diff for one file. */
export function parseDiff(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNumber = 0;
  let newNumber = 0;
  let inHunk = false;
  const push = (line: Omit<DiffLine, "id">) => lines.push({ id: lines.length, ...line });
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHunk = true;
      oldNumber = Number(hunk[1]);
      newNumber = Number(hunk[2]);
      push({ type: "hunk", oldNumber: null, newNumber: null, text: line });
      continue;
    }
    if (!inHunk) continue;
    const text = line.slice(1);
    if (line.startsWith("+")) push({ type: "added", oldNumber: null, newNumber: newNumber++, text });
    else if (line.startsWith("-")) push({ type: "removed", oldNumber: oldNumber++, newNumber: null, text });
    else if (line.startsWith(" "))
      push({ type: "context", oldNumber: oldNumber++, newNumber: newNumber++, text });
  }
  return lines;
}
