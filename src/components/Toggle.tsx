import { Check, Minus } from "lucide-react";
import { Checkbox as CheckboxPrimitive, Switch as SwitchPrimitive, ToggleGroup } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { useFieldProps } from "./Field";
import type { IconType } from "./types";

export interface CheckboxProps {
  checked: boolean | "indeterminate";
  onCheckedChange: (checked: boolean) => void;
  /** Visible text. Use `ariaLabel` when the text is elsewhere. */
  label?: ReactNode;
  help?: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  /** Use -1 inside list rows, where the list handles the keyboard. */
  tabIndex?: number;
  className?: string;
}

export function Checkbox({
  checked,
  onCheckedChange,
  label,
  help,
  ariaLabel,
  disabled,
  tabIndex,
  className,
}: CheckboxProps) {
  const field = useFieldProps();
  const box = (
    <CheckboxPrimitive.Root
      {...field}
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next === true)}
      disabled={disabled}
      tabIndex={tabIndex}
      aria-label={ariaLabel}
      className="flex size-[1.2em] shrink-0 items-center justify-center rounded-[4px] border border-line-control bg-raised text-accent-fg transition-colors hover:border-fg disabled:opacity-45 data-[state=checked]:border-accent data-[state=indeterminate]:border-accent data-[state=checked]:bg-accent data-[state=indeterminate]:bg-accent"
    >
      <CheckboxPrimitive.Indicator>
        {checked === "indeterminate" ? (
          <Minus className="size-[0.9em]" strokeWidth={3} aria-hidden />
        ) : (
          <Check className="size-[0.9em]" strokeWidth={3} aria-hidden />
        )}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
  if (!label) return <span className={cn("inline-flex", className)}>{box}</span>;
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the Radix button rendered inside
    <label className={cn("flex items-start gap-2.5 text-base", disabled && "opacity-60", className)}>
      <span className="mt-[0.12em] inline-flex">{box}</span>
      <span className="min-w-0">
        {label}
        {help && <span className="block text-pretty text-muted text-sm">{help}</span>}
      </span>
    </label>
  );
}

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
}

/** For settings applied at once. Use a checkbox inside a form that is submitted. */
export function Switch({ checked, onCheckedChange, ariaLabel, disabled }: SwitchProps) {
  const field = useFieldProps();
  return (
    <SwitchPrimitive.Root
      {...field}
      checked={checked}
      onCheckedChange={onCheckedChange}
      aria-label={ariaLabel}
      disabled={disabled}
      className="relative h-[22px] w-[38px] shrink-0 rounded-full border border-line-control bg-sunken transition-colors disabled:opacity-45 data-[state=checked]:border-accent data-[state=checked]:bg-accent compact:h-[18px] compact:w-[31px]"
    >
      <SwitchPrimitive.Thumb className="block size-4 translate-x-[2px] rounded-full bg-subtle transition-transform duration-150 data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-accent-fg compact:size-3 compact:data-[state=checked]:translate-x-[15px]" />
    </SwitchPrimitive.Root>
  );
}

export interface SegmentedOption<V extends string> {
  value: V;
  label: string;
  icon?: IconType;
}

export interface SegmentedProps<V extends string> {
  value: V;
  onValueChange: (value: V) => void;
  options: readonly SegmentedOption<V>[];
  label: string;
  /** Hides the text, which stays available to screen readers. */
  iconOnly?: boolean;
  className?: string;
}

/** A small exclusive choice where every option should stay visible. */
export function Segmented<V extends string>({
  value,
  onValueChange,
  options,
  label,
  iconOnly,
  className,
}: SegmentedProps<V>) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      aria-label={label}
      onValueChange={(next) => next && onValueChange(next as V)}
      className={cn("inline-flex rounded-control border border-line bg-sunken p-0.5", className)}
    >
      {options.map(({ value: option, label: text, icon: Icon }) => (
        <ToggleGroup.Item
          key={option}
          value={option}
          aria-label={iconOnly ? text : undefined}
          title={iconOnly ? text : undefined}
          className="inline-flex h-control-sm items-center gap-1.5 whitespace-nowrap rounded-[calc(var(--r-control)-2px)] px-3 text-muted text-sm transition-colors hover:text-fg data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-fg data-[state=on]:shadow-[0_1px_2px_rgb(0_0_0/0.14)] compact:px-2"
        >
          {Icon && <Icon className="size-icon shrink-0" aria-hidden />}
          {!iconOnly && text}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
