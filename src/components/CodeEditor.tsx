import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { codeTheme } from "./CodeView";
import { cn } from "./cn";
import { highlighter } from "./diff/syntax";

export interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  /** A name CodeMirror knows. */
  language?: string;
  readOnly?: boolean;
  /** Ctrl+S. */
  onSave?: () => void;
  className?: string;
}

/** A code editor that fills its parent. Import it lazily: CodeMirror is large. Tab leaves it, as any field. */
export default function CodeEditor({
  value,
  onChange,
  label,
  language,
  readOnly = false,
  onSave,
  className,
}: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const calls = useRef({ value, onChange, onSave });
  calls.current = { value, onChange, onSave };

  useEffect(() => {
    if (!host.current) return;
    const colours = new Compartment();
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: calls.current.value,
        extensions: [
          lineNumbers(),
          history(),
          highlightActiveLine(),
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                calls.current.onSave?.();
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          EditorView.contentAttributes.of({ "aria-label": label, "aria-multiline": "true" }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) calls.current.onChange(update.state.doc.toString());
          }),
          codeTheme,
          syntaxHighlighting(highlighter),
          colours.of([]),
        ],
      }),
    });
    view.current = editor;
    const known = language && LanguageDescription.matchLanguageName(languages, language);
    if (known) {
      void known.load().then((support) => {
        if (view.current === editor) editor.dispatch({ effects: colours.reconfigure(support) });
      });
    }
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [label, language, readOnly]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === value) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
  }, [value]);

  return <div ref={host} className={cn("h-full min-h-0", className)} />;
}
