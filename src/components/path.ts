/** A byte that is not valid UTF-8, as git-core writes it: NUL and two hexadecimal digits. */
const invalidByte = /\0[0-9a-f]{2}/gi;
// Line breaks, and the invisible characters that can disguise a name, such as a right-to-left override.
const invisible = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * A path for display only. Always send the original back to the backend: git identifies the file by it.
 */
export function displayPath(path: string): string {
  return path.replace(invalidByte, "\ufffd").replace(invisible, (character) => {
    const code = character.charCodeAt(0);
    // The Unicode pictures of control characters: a line break shows as "␊".
    return code < 0x20 ? String.fromCharCode(0x2400 + code) : "\ufffd";
  });
}
