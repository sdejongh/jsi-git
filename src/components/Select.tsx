import { Check, ChevronDown } from "lucide-react";
import { Select as Primitive } from "radix-ui";
import { cn } from "./cn";
import { useFieldProps } from "./Field";
import type { IconType } from "./types";

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  description?: string;
  icon?: IconType;
  disabled?: boolean;
}

export interface SelectProps<V extends string> {
  value: V | undefined;
  onValueChange: (value: V) => void;
  options: readonly SelectOption<V>[];
  placeholder?: string;
  /** Needed outside a <Field>. */
  label?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
}

export function Select<V extends string>({
  value,
  onValueChange,
  options,
  placeholder,
  label,
  size = "md",
  disabled,
  className,
}: SelectProps<V>) {
  const field = useFieldProps();
  return (
    <Primitive.Root value={value} onValueChange={(next) => onValueChange(next as V)} disabled={disabled}>
      <Primitive.Trigger
        {...field}
        aria-label={label}
        className={cn(
          "inline-flex min-w-0 items-center justify-between gap-2 rounded-control border border-line-control bg-raised px-3 text-left hover:bg-hover disabled:opacity-50 data-[placeholder]:text-subtle compact:px-2",
          size === "md" ? "h-control text-base" : "h-control-sm text-sm",
          className,
        )}
      >
        <span className="truncate">
          <Primitive.Value placeholder={placeholder} />
        </span>
        <Primitive.Icon asChild>
          <ChevronDown className="size-4 shrink-0 text-subtle" aria-hidden />
        </Primitive.Icon>
      </Primitive.Trigger>
      <Primitive.Portal>
        <Primitive.Content
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) animate-[pop-in_120ms_ease-out] overflow-hidden rounded-panel border border-line bg-raised p-1 shadow-raised"
        >
          <Primitive.Viewport>
            {options.map(({ value: option, label: text, description, icon: Icon, disabled: off }) => (
              <Primitive.Item
                key={option}
                value={option}
                disabled={off}
                className="flex min-h-control-sm items-center gap-2 rounded-row px-2 py-1 text-base outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-selected"
              >
                {Icon && <Icon className="size-icon text-muted" aria-hidden />}
                <div className="min-w-0 flex-1">
                  <Primitive.ItemText>{text}</Primitive.ItemText>
                  {description && <div className="text-muted text-sm">{description}</div>}
                </div>
                <span className="w-4">
                  <Primitive.ItemIndicator>
                    <Check className="size-4 text-accent-text" aria-hidden />
                  </Primitive.ItemIndicator>
                </span>
              </Primitive.Item>
            ))}
          </Primitive.Viewport>
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}
