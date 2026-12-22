/** Control characters as their Unicode pictures, so a line break in a name does not break the layout. */
const picture = (character: string) => String.fromCodePoint(0x2400 + (character.codePointAt(0) ?? 0));

/**
 * A path for reading only. Bytes that are not UTF-8 arrive as NUL followed by two hexadecimal digits and are
 * shown as "\xE9". Always send the original string back to the backend.
 */
export function displayPath(path: string): string {
  return (
    path
      // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is how git-core escapes a byte
      .replace(/\u0000([0-9a-f]{2})/gi, (_, byte: string) => `\\x${byte.toUpperCase()}`)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters to replace
      .replace(/[\u0000-\u001f]/g, picture)
  );
}

export const fileName = (path: string) => displayPath(path.slice(path.lastIndexOf("/") + 1));

const imageTypes: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** The type of an image that can be previewed, or null. */
export function imageType(path: string): string | null {
  return imageTypes[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? null;
}
