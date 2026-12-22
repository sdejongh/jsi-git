/** A message in the two parts of the form. */
export interface Message {
  summary: string;
  description: string;
}

/** Beyond this, a summary is cut in most lists. */
export const COMFORTABLE = 50;
export const LONG = 72;

export const noMessage: Message = { summary: "", description: "" };

export function splitMessage(text: string): Message {
  const [summary = "", ...rest] = text.replace(/\r\n/g, "\n").replace(/^\n+/, "").split("\n");
  return { summary, description: rest.join("\n").replace(/^\n+|\s+$/g, "") };
}

export function joinMessage({ summary, description }: Message): string {
  const body = description.replace(/^\s*\n|\s+$/g, "");
  return body === "" ? summary.trim() : `${summary.trim()}\n\n${body}`;
}

export const isSameMessage = (a: Message, b: Message) => joinMessage(a) === joinMessage(b);
export const isEmptyMessage = (message: Message) => joinMessage(message) === "";

/**
 * A template in the two parts. A template that starts with a comment, or with an empty line, leaves the
 * summary to write.
 */
export function splitTemplate(text: string, commentPrefix: string): Message {
  const isTitled = text !== "" && !text.startsWith("\n") && !text.startsWith(commentPrefix);
  return isTitled ? splitMessage(text) : { summary: "", description: text.replace(/^\n+|\s+$/g, "") };
}

export const hasComments = (text: string, commentPrefix: string) =>
  text.split("\n").some((line) => line.startsWith(commentPrefix));

/** Lines that stay as they are: quotes, code, lists that would be hard to continue, and trailers. */
const isFixed = (line: string) => /^(\s|>|\||#|[A-Z][\w-]*: )/.test(line) || !/\s/.test(line.trim());

/** Cuts the long lines of paragraphs at spaces, without joining the short ones. */
export function wrapText(text: string, width = LONG): string {
  return text
    .split("\n")
    .flatMap((line) => {
      if (line.length <= width || isFixed(line)) return [line];
      const indent = /^[-*•] /.test(line) ? "  " : "";
      const lines: string[] = [];
      let current = "";
      for (const word of line.split(" ")) {
        const next = current === "" ? word : `${current} ${word}`;
        if (current.trim() !== "" && next.length > width) {
          lines.push(current);
          current = indent + word;
        } else current = next;
      }
      return [...lines, current];
    })
    .join("\n");
}

/* -------------------------------------------------------------------- people */

export interface PersonName {
  name: string;
  email: string;
}

export const formatPerson = ({ name, email }: PersonName) => `${name} <${email}>`;

export const isEmail = (text: string) => /^[^\s<>@]+@[^\s<>@]+$/.test(text);

/** Reads "Name <address>". */
export function parsePerson(text: string): PersonName | null {
  const match = /^\s*([^<>\n]*[^<>\s])\s*<\s*([^\s<>]+)\s*>\s*$/.exec(text);
  const [, name, email] = match ?? [];
  return name && email && isEmail(email) ? { name, email } : null;
}

/* --------------------------------------------------------------------- dates */

const two = (value: number) => String(value).padStart(2, "0");

/** For `<input type="datetime-local">`, in the time zone of the computer. */
export function toLocalInput(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

export function toCommitDate(value: string): { time: number; utcOffset: number } | null {
  const date = new Date(value);
  const time = date.getTime();
  return value === "" || Number.isNaN(time)
    ? null
    : { time: Math.floor(time / 1000), utcOffset: 0 - date.getTimezoneOffset() };
}
