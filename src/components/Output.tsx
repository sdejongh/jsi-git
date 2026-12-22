import { useEffect, useRef } from "react";

/** What a program prints, followed to its end while it runs. */
export function Output({ text, label, empty }: { text: string; label: string; empty?: string }) {
  const box = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the text
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  return (
    <div
      ref={box}
      role="log"
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls must be reachable
      tabIndex={0}
      className="max-h-64 min-h-16 select-text overflow-auto whitespace-pre-wrap break-words rounded-control bg-sunken p-3 font-mono text-sm"
    >
      {text || <span className="text-muted">{empty}</span>}
    </div>
  );
}
