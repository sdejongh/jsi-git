/** The longest part of a title worth having in the name of a branch. */
const longest = 40;

/** "Login fails: 500 on Safari" (12) becomes "12-login-fails-500-on-safari". */
export function branchNameOf(number: number, title: string): string {
  const words = title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  let name = String(number);
  for (const word of words) {
    if (name.length + word.length + 1 > longest) break;
    name += `-${word}`;
  }
  return name;
}
