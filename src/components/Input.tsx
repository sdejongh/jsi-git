import { Search, X } from "lucide-react";
import type { InputHTMLAttributes, Ref, TextareaHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "./cn";
import { useFieldProps } from "./Field";

export const inputClass =
  "w-full min-w-0 rounded-control border border-line-control bg-raised px-3 text-base text-fg placeholder:text-subtle hover:border-subtle focus:border-focus focus:outline-2 focus:outline-offset-0 focus:outline-focus/35 disabled:opacity-50 aria-invalid:border-danger aria-invalid:outline-danger/30 compact:px-2";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** Use the monospaced font, for paths, refs and hashes. */
  mono?: boolean;
  ref?: Ref<HTMLInputElement>;
}

/** Inside a <Field>, the id, description and error state are wired automatically. */
export function Input({ mono, className, ...rest }: InputProps) {
  const field = useFieldProps();
  return (
    <input
      autoComplete="off"
      spellCheck={false}
      {...field}
      {...rest}
      className={cn(inputClass, "h-control", mono && "font-mono text-sm", className)}
    />
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
  ref?: Ref<HTMLTextAreaElement>;
}

export function Textarea({ mono, className, ...rest }: TextareaProps) {
  const field = useFieldProps();
  return (
    <textarea
      {...field}
      {...rest}
      className={cn(inputClass, "min-h-20 resize-y py-2", mono && "font-mono text-sm", className)}
    />
  );
}

export interface SearchInputProps extends Omit<InputProps, "value" | "onChange" | "type"> {
  value: string;
  onValueChange: (value: string) => void;
  /** Describes what is searched; also used as the placeholder. */
  label: string;
  tone?: "surface" | "chrome";
}

export function SearchInput({
  value,
  onValueChange,
  label,
  tone = "surface",
  className,
  onKeyDown,
  ...rest
}: SearchInputProps) {
  const { t } = useTranslation("components");
  return (
    <div className={cn("relative flex items-center", className)}>
      <Search
        className={cn(
          "pointer-events-none absolute left-2.5 size-icon compact:left-2",
          tone === "chrome" ? "text-chrome-muted" : "text-subtle",
        )}
        aria-hidden
      />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value !== "") {
            event.stopPropagation();
            onValueChange("");
          }
          onKeyDown?.(event);
        }}
        className={cn(
          inputClass,
          "[&::-webkit-search-cancel-button]:hidden h-control-sm pr-7 pl-8 text-sm compact:pl-7",
          tone === "chrome" &&
            "border-transparent bg-chrome-hover text-chrome-fg placeholder:text-chrome-muted hover:border-chrome-muted/40",
        )}
        {...rest}
      />
      {value !== "" && (
        <button
          type="button"
          aria-label={t("clearSearch")}
          onClick={() => onValueChange("")}
          className="absolute right-1.5 rounded p-0.5 text-subtle hover:text-fg"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}
