import { useTranslation } from "react-i18next";
import { cn, type Tone, toneClass } from "@/components";
import type { RowKind } from "./entries";

const marks: Record<RowKind, { letter: string; tone: Tone }> = {
  added: { letter: "A", tone: "added" },
  untracked: { letter: "N", tone: "added" },
  modified: { letter: "M", tone: "modified" },
  typeChanged: { letter: "T", tone: "modified" },
  deleted: { letter: "D", tone: "removed" },
  renamed: { letter: "R", tone: "renamed" },
  copied: { letter: "C", tone: "renamed" },
  unmerged: { letter: "!", tone: "conflict" },
  conflicted: { letter: "!", tone: "conflict" },
  hidden: { letter: "H", tone: "neutral" },
  ignored: { letter: "I", tone: "neutral" },
};

/** The letter git uses for a change, with its meaning as a tooltip. */
export function ChangeIcon({ kind }: { kind: RowKind }) {
  const { t } = useTranslation("changes");
  const { letter, tone } = marks[kind];
  const label = t(`kind.${kind}`);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] font-bold text-[11px] leading-none compact:size-4 compact:text-[10px]",
        toneClass[tone],
      )}
    >
      {letter}
    </span>
  );
}
