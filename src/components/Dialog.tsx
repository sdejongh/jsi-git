import { X } from "lucide-react";
import { Dialog as Primitive } from "radix-ui";
import type { FormEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "./Button";
import { cn } from "./cn";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  /** Buttons, right-aligned: the way out first, the main action last. */
  footer?: ReactNode;
  /** Wraps the content in a form, so Enter submits it. */
  onSubmit?: () => void;
  size?: "sm" | "md" | "lg" | "xl";
  /** Removes the body padding, for lists and split content. */
  flush?: boolean;
  /** "alertdialog" for a question that must be answered. */
  role?: "dialog" | "alertdialog";
  children?: ReactNode;
}

const widths = { sm: "max-w-[440px]", md: "max-w-[560px]", lg: "max-w-[760px]", xl: "max-w-[1000px]" };

/** Starts in the content rather than on the close button or on the one that copies the command. */
function focusContent(event: Event) {
  const content = event.currentTarget as HTMLElement;
  const body = content.querySelector("[data-dialog-body]");
  const candidates = body?.querySelectorAll<HTMLElement>(
    "input, textarea, select, button, a[href], [tabindex='0']",
  );
  const first = [...(candidates ?? [])].find((element) => !element.closest("[data-command]"));
  event.preventDefault();
  (first ?? content).focus();
}

export const overlayClass = "fixed inset-0 z-40 animate-[fade-in_140ms_ease-out] bg-scrim";

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  footer,
  onSubmit,
  size = "md",
  flush,
  role,
  children,
}: DialogProps) {
  const { t } = useTranslation("components");
  const body = (
    <>
      {children !== undefined && (
        <div
          data-dialog-body
          className={cn("min-h-0 flex-1 overflow-auto", !flush && "px-6 pt-1 pb-5 compact:px-4 compact:pb-4")}
        >
          {children}
        </div>
      )}
      {footer && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-line border-t px-6 py-4 compact:px-4 compact:py-2.5">
          {footer}
        </div>
      )}
    </>
  );
  return (
    <Primitive.Root open={open} onOpenChange={onOpenChange}>
      <Primitive.Portal>
        <Primitive.Overlay className={overlayClass} />
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center p-6">
          <Primitive.Content
            {...(role ? { role } : {})}
            {...(description ? {} : { "aria-describedby": undefined })}
            onOpenAutoFocus={focusContent}
            className={cn(
              "pointer-events-auto flex max-h-full w-full animate-[pop-in_160ms_ease-out] flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-raised outline-none",
              widths[size],
            )}
          >
            <header className="flex shrink-0 items-start gap-4 px-6 pt-5 pb-3 compact:px-4 compact:pt-3 compact:pb-2">
              <div className="min-w-0 flex-1">
                <Primitive.Title className="text-balance font-semibold text-lg">{title}</Primitive.Title>
                {description && (
                  <Primitive.Description className="mt-1 text-pretty text-muted">
                    {description}
                  </Primitive.Description>
                )}
              </div>
              <Primitive.Close asChild>
                <IconButton icon={X} label={t("close")} size="sm" tooltip={false} className="-mr-1.5" />
              </Primitive.Close>
            </header>
            {onSubmit ? (
              <form
                className="flex min-h-0 flex-1 flex-col"
                onSubmit={(event: FormEvent) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSubmit();
                }}
              >
                {body}
              </form>
            ) : (
              body
            )}
          </Primitive.Content>
        </div>
      </Primitive.Portal>
    </Primitive.Root>
  );
}

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  footer?: ReactNode;
  width?: number;
  children: ReactNode;
}

/** A modal side panel, for a secondary task that needs room. View details use the shell's own drawer. */
export function Drawer({ open, onOpenChange, title, footer, width = 440, children }: DrawerProps) {
  const { t } = useTranslation("components");
  return (
    <Primitive.Root open={open} onOpenChange={onOpenChange}>
      <Primitive.Portal>
        <Primitive.Overlay className={overlayClass} />
        <Primitive.Content
          aria-describedby={undefined}
          style={{ width }}
          className="fixed inset-y-0 right-0 z-40 flex max-w-[calc(100vw-48px)] animate-[drawer-in_180ms_ease-out] flex-col border-line border-l bg-surface shadow-raised outline-none"
        >
          <header className="flex h-header shrink-0 items-center gap-3 border-line border-b px-5 compact:px-3">
            <Primitive.Title className="min-w-0 flex-1 truncate font-semibold text-lg">
              {title}
            </Primitive.Title>
            <Primitive.Close asChild>
              <IconButton icon={X} label={t("close")} size="sm" tooltip={false} />
            </Primitive.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-auto p-5 compact:p-3">{children}</div>
          {footer && (
            <div className="flex shrink-0 justify-end gap-2 border-line border-t px-5 py-3 compact:px-3">
              {footer}
            </div>
          )}
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}
