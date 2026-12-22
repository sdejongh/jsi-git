import { type Extension, RangeSet } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { useMemo } from "react";
import CodeView from "@/components/CodeView";
import { displayPath } from "../model/paths";
import { toLf } from "../model/regions";
import { changedWords } from "./words";

const mark = Decoration.mark({ class: "cm-changed-word" });
const theme = EditorView.theme({
  ".cm-changed-word": { backgroundColor: "var(--modified-soft)", boxShadow: "0 1px 0 var(--modified)" },
});

/** A read-only text with what changed since the original version, starting at the first change. */
export default function TextPreview({
  text,
  original,
  label,
}: {
  text: string;
  original: string | null;
  label: string;
}) {
  const value = toLf(text);
  const extensions = useMemo((): Extension[] => {
    const words = original === null ? [] : changedWords(toLf(original), value);
    const decorations = RangeSet.of(words.map(({ from, to }) => mark.range(from, to)));
    return [theme, EditorView.decorations.of(decorations)];
  }, [value, original]);
  return <CodeView value={value} label={displayPath(label)} extensions={extensions} />;
}
