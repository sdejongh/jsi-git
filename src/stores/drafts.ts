import { create } from "zustand";

/**
 * Texts being written and not saved yet, so that going to another view does not lose them. They end with
 * the window.
 */
const useDrafts = create<{ texts: Readonly<Record<string, string>> }>(() => ({ texts: {} }));

function setDraft(key: string, text: string | null): void {
  useDrafts.setState(({ texts }) => {
    const { [key]: _, ...others } = texts;
    return { texts: text === null ? others : { ...others, [key]: text } };
  });
}

/** For tests: drafts outlive what wrote them. */
export const clearDrafts = () => useDrafts.setState({ texts: {} });

/** Editors only know "\n". */
export const toEditor = (text: string) => text.replace(/\r\n?/g, "\n");
/** Gives a file back the line endings it had. */
export const fromEditor = (text: string, saved: string) =>
  saved.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text;

export interface Draft {
  text: string;
  isChanged: boolean;
  change: (text: string) => void;
  discard: () => void;
}

/** The draft of a text, or else the text as saved. */
export function useDraft(key: string, saved: string): Draft {
  const original = toEditor(saved);
  const text = useDrafts((state) => state.texts[key]) ?? original;
  return {
    text,
    isChanged: text !== original,
    change: (next) => setDraft(key, next === original ? null : next),
    discard: () => setDraft(key, null),
  };
}
