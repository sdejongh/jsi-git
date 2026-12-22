import { CircleAlert } from "lucide-react";
import { createContext, type ReactNode, useContext, useId } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "./cn";

interface FieldContextValue {
  id: string;
  describedBy?: string;
  invalid: boolean;
  required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/** Attributes that link a form control to the surrounding <Field>. Empty outside of one. */
export function useFieldProps(): Record<string, unknown> {
  const field = useContext(FieldContext);
  if (!field) return {};
  return {
    id: field.id,
    "aria-describedby": field.describedBy,
    "aria-invalid": field.invalid || undefined,
    "aria-required": field.required || undefined,
  };
}

export interface FieldProps {
  label: ReactNode;
  /** Explains the choice in plain words. Shown in every mode, because forms are read before acting. */
  help?: ReactNode;
  error?: ReactNode;
  optional?: boolean;
  required?: boolean;
  /** Puts the control on the right of its label, for switches and short selects. */
  inline?: boolean;
  className?: string;
  children: ReactNode;
}

export function Field({
  label,
  help,
  error,
  optional,
  required = false,
  inline = false,
  className,
  children,
}: FieldProps) {
  const { t } = useTranslation("components");
  const id = useId();
  const hintId = `${id}-hint`;
  const text = (
    <div className={cn("flex min-w-0 flex-col gap-0.5", inline && "flex-1")}>
      <label htmlFor={id} className="font-medium text-base">
        {label}
        {optional && <span className="ml-1.5 font-normal text-sm text-subtle">{t("optional")}</span>}
      </label>
      {inline && (error || help) && (
        <p
          id={hintId}
          role={error ? "alert" : undefined}
          className={cn("text-pretty text-sm", error ? "text-danger" : "text-muted")}
        >
          {error || help}
        </p>
      )}
    </div>
  );
  return (
    <FieldContext.Provider
      value={{
        id,
        describedBy: help || error ? hintId : undefined,
        invalid: Boolean(error),
        required,
      }}
    >
      <div
        className={cn("flex", inline ? "items-center justify-between gap-6" : "flex-col gap-1.5", className)}
      >
        {text}
        {children}
        {!inline &&
          (error ? (
            <p id={hintId} role="alert" className="flex items-start gap-1.5 text-danger text-sm">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {error}
            </p>
          ) : (
            help && (
              <p id={hintId} className="text-pretty text-muted text-sm">
                {help}
              </p>
            )
          ))}
      </div>
    </FieldContext.Provider>
  );
}
