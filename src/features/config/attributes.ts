/** The attributes that answer common needs. */
export const rules = {
  text: "text=auto",
  lf: "text eol=lf",
  crlf: "text eol=crlf",
  binary: "binary",
  noDiff: "-diff",
  ours: "merge=ours",
  union: "merge=union",
  noExport: "export-ignore",
  generated: "linguist-generated",
} as const;

/** Adds a line at the end of a text, which may not end with a newline. */
export const appendLine = (text: string, line: string) =>
  `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`;
