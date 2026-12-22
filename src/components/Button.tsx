import { LoaderCircle } from "lucide-react";
import type { ButtonHTMLAttributes, Ref } from "react";
import { cn } from "./cn";
import { Tooltip } from "./Tooltip";
import type { IconType } from "./types";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
export type ButtonSize = "sm" | "md" | "lg";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-accent text-accent-fg hover:bg-accent-hover",
  secondary:
    "border border-line-control/60 bg-raised text-fg hover:border-line-control hover:bg-hover data-[state=open]:bg-hover",
  ghost: "text-fg hover:bg-hover data-[state=open]:bg-hover",
  danger: "bg-danger text-danger-fg hover:bg-danger-hover",
  "danger-ghost": "text-danger hover:bg-removed-soft",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-control-sm gap-1.5 px-2.5 text-sm",
  md: "h-control gap-2 px-3.5 text-base compact:px-2.5",
  lg: "h-control-lg gap-2.5 px-5 text-base compact:px-3",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconType;
  /** Shows a spinner and blocks clicks while keeping the button focusable. */
  loading?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = "secondary",
  size = "md",
  icon: Icon,
  loading = false,
  className,
  children,
  onClick,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      aria-busy={loading || undefined}
      onClick={loading ? undefined : onClick}
      className={cn(
        "inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-control font-medium transition-colors duration-100 active:translate-y-px disabled:pointer-events-none disabled:opacity-45",
        sizes[size],
        variants[variant],
        loading && "cursor-progress",
        className,
      )}
      {...rest}
    >
      {loading ? (
        <LoaderCircle className="size-icon animate-spin" aria-hidden />
      ) : (
        Icon && <Icon className="size-icon shrink-0" aria-hidden />
      )}
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconType;
  /** Required: read by screen readers and shown as the tooltip. */
  label: string;
  shortcut?: string;
  size?: "sm" | "md";
  variant?: "ghost" | "secondary" | "chrome";
  /** Set to false when the label is already visible next to the button. */
  tooltip?: boolean;
  /** Marks a toggle as on. */
  pressed?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({
  icon: Icon,
  label,
  shortcut,
  size = "md",
  variant = "ghost",
  tooltip = true,
  pressed,
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  const button = (
    <button
      type={type}
      aria-label={label}
      aria-pressed={pressed}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-control transition-colors duration-100 disabled:pointer-events-none disabled:opacity-40",
        size === "md" ? "size-control" : "size-control-sm",
        variant === "ghost" && "text-muted hover:bg-hover hover:text-fg data-[state=open]:bg-hover",
        variant === "secondary" &&
          "border border-line-control/60 bg-raised text-fg hover:border-line-control hover:bg-hover",
        variant === "chrome" &&
          "text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg data-[state=open]:bg-chrome-hover",
        pressed && (variant === "chrome" ? "bg-chrome-active text-chrome-fg" : "bg-selected text-fg"),
        className,
      )}
      {...rest}
    >
      <Icon className="size-icon" aria-hidden />
    </button>
  );
  if (!tooltip) return button;
  return (
    <Tooltip content={label} shortcut={shortcut}>
      {button}
    </Tooltip>
  );
}
