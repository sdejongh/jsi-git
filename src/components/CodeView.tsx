import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { cn } from "./cn";

/** CodeMirror colours and metrics taken from the design tokens, so editors follow the mode and theme. */
export const codeTheme: Extension = EditorView.theme({
  "&": { height: "100%", backgroundColor: "transparent", color: "var(--fg)", fontSize: "var(--fs-sm)" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.55", fontVariantLigatures: "none" },
  ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--fg-subtle)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px", minWidth: "44px" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
    backgroundColor: "color-mix(in oklch, var(--focus) 28%, transparent) !important",
  },
  ".cm-cursor": { borderLeftColor: "var(--fg)" },
  ".cm-activeLine": { backgroundColor: "var(--hover)" },
});

export interface CodeViewProps {
  value: string;
  label: string;
  /** Extra extensions: language, decorations, keymaps. Memoise the array. */
  extensions?: readonly Extension[];
  className?: string;
}

/** A read-only code viewer. Import it lazily: CodeMirror is large. */
export default function CodeView({ value, label, extensions, className }: CodeViewProps) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          EditorState.readOnly.of(true),
          EditorView.contentAttributes.of({ "aria-label": label }),
          codeTheme,
          extensions ? [...extensions] : [],
        ],
      }),
    });
    return () => view.destroy();
  }, [value, label, extensions]);
  return <div ref={host} className={cn("h-full min-h-0", className)} />;
}
