/** Lower case without accents, so "depot" finds "dépôt". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

/**
 * Scores a search from 0 (no match) to 1. Every word must be found; a match at the start of a word counts
 * more than one inside it.
 */
export function matchText(texts: readonly string[], search: string): number {
  const haystack = fold(texts.join(" "));
  const words = fold(search).split(/\s+/).filter(Boolean);
  let score = 1;
  for (const word of words) {
    const index = haystack.indexOf(word);
    if (index === -1) return 0;
    if (index > 0) score *= /[\s/_-]/.test(haystack[index - 1] ?? "") ? 0.9 : 0.6;
  }
  return score;
}
