import { type RefObject, useLayoutEffect, useState } from "react";

export interface CodeMetrics {
  /** Width of a character, in pixels. */
  character: number;
  /** Width available for the text of a line, in pixels. */
  text: number;
}

/**
 * Measures the grid: a rendered line, and the `[data-ruler]` element, which holds 100 characters.
 * `dependencies` are what changes the width of the gutter or the font.
 */
export function useCodeMetrics(scroller: RefObject<HTMLElement | null>, dependencies: string): CodeMetrics {
  const [metrics, setMetrics] = useState<CodeMetrics>({ character: 8, text: 600 });
  // biome-ignore lint/correctness/useExhaustiveDependencies: they are a reason to measure again
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    let active = true;
    const measure = () => {
      if (!active) return;
      const ruler = element.querySelector("[data-ruler]")?.getBoundingClientRect().width;
      const text = element.querySelector("[data-code]")?.clientWidth;
      setMetrics((current) => {
        const next = {
          character: ruler ? ruler / 100 : current.character,
          text: text ? text - 12 : current.text,
        };
        return next.character === current.character && next.text === current.text ? current : next;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // The code font may arrive after the first rendering.
    void document.fonts?.ready.then(measure);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [scroller, dependencies]);
  return metrics;
}
