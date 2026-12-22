import { RadioGroup } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "./cn";

export interface RadioOption<V extends string> {
  value: V;
  label: ReactNode;
  help?: ReactNode;
  disabled?: boolean;
}

export interface RadioListProps<V extends string> {
  value: V;
  onValueChange: (value: V) => void;
  options: readonly RadioOption<V>[];
  /** Names the choice. */
  label: string;
  className?: string;
}

/** An exclusive choice whose options need a sentence each. For short ones, use <Segmented> or <Select>. */
export function RadioList<V extends string>({
  value,
  onValueChange,
  options,
  label,
  className,
}: RadioListProps<V>) {
  return (
    <RadioGroup.Root
      value={value}
      onValueChange={(next) => onValueChange(next as V)}
      aria-label={label}
      className={cn("flex flex-col gap-2 compact:gap-1.5", className)}
    >
      {options.map(({ value: option, label: text, help, disabled }) => (
        // biome-ignore lint/a11y/noLabelWithoutControl: the control is the Radix button rendered inside
        <label key={option} className={cn("flex items-start gap-2.5 text-base", disabled && "opacity-50")}>
          <RadioGroup.Item
            value={option}
            disabled={disabled}
            className="mt-[0.12em] flex size-[1.2em] shrink-0 items-center justify-center rounded-full border border-line-control bg-raised hover:border-fg data-[state=checked]:border-accent"
          >
            <RadioGroup.Indicator className="size-[0.6em] rounded-full bg-accent" />
          </RadioGroup.Item>
          <span className="min-w-0">
            {text}
            {help && <span className="block text-pretty text-muted text-sm">{help}</span>}
          </span>
        </label>
      ))}
    </RadioGroup.Root>
  );
}
