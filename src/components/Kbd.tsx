import { formatBinding } from "@/app/shortcuts/bindings";
import { cn } from "./cn";

/** A keyboard shortcut written for the current platform and language. */
export function Kbd({ binding, className }: { binding: string; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-[4px] border border-current/20 px-1 font-sans text-[11px] leading-[1.5] opacity-75",
        className,
      )}
    >
      {formatBinding(binding)}
    </kbd>
  );
}
