import { useTranslation } from "react-i18next";
import { cn } from "@/components/cn";

const maxDots = 4;

/**
 * Draws where the branch stands: local commits above, remote commits below, from the last common commit.
 * One straight line means both sides are the same.
 */
export function SyncTrack({
  ahead,
  behind,
  active,
  className,
}: {
  ahead: number;
  behind: number;
  /** Direction of a transfer in progress. */
  active?: "in" | "out" | null;
  className?: string;
}) {
  const { t } = useTranslation("shell");
  const label = ahead === 0 && behind === 0 ? t("sync.upToDate") : t("sync.position", { ahead, behind });
  const dots = (count: number) => Array.from({ length: Math.min(count, maxDots) }, (_, i) => 30 + i * 12);
  const end = (count: number) => (count === 0 ? 76 : 30 + (Math.min(count, maxDots) - 1) * 12);
  const line = "fill-none stroke-[1.75]";
  if (ahead === 0 && behind === 0) {
    return (
      <svg viewBox="0 0 80 28" role="img" aria-label={label} className={cn("h-7 w-20 shrink-0", className)}>
        <path d="M6 14H74" className={cn(line, "stroke-line-control")} />
        <circle cx="6" cy="14" r="3.5" className="fill-line-control" />
        <circle cx="70" cy="14" r="4.5" className="fill-accent-text" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 80 28" role="img" aria-label={label} className={cn("h-7 w-20 shrink-0", className)}>
      {behind > 0 && (
        <path d={`M6 14C16 14 16 22 26 22H${end(behind)}`} className={cn(line, "stroke-line-control")} />
      )}
      {ahead > 0 && (
        <path d={`M6 14C16 14 16 6 26 6H${end(ahead)}`} className={cn(line, "stroke-accent-text")} />
      )}
      {ahead > 0 && behind === 0 && <path d="M6 14H26" className={cn(line, "stroke-line-control")} />}
      <circle cx="6" cy="14" r="3.5" className="fill-line-control" />
      {dots(ahead).map((x) => (
        <circle
          key={x}
          cx={x}
          cy="6"
          r="4"
          className={cn(
            "fill-accent-text",
            active === "out" && "animate-[travel-out_900ms_ease-in_infinite]",
          )}
        />
      ))}
      {dots(behind).map((x) => (
        <circle
          key={x}
          cx={x}
          cy="22"
          r="3.25"
          className={cn(
            "fill-surface stroke-[1.75] stroke-muted",
            active === "in" && "animate-[travel-in_900ms_ease-in_infinite]",
          )}
        />
      ))}
    </svg>
  );
}
