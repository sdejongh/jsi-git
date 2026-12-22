import { CircleAlert, CircleCheck, Info, RotateCw, TriangleAlert, X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { describeError, normalizeError } from "@/ipc/errors";
import { Button, IconButton } from "./Button";
import { cn } from "./cn";
import type { IconType } from "./types";

export interface EmptyStateProps {
  icon?: IconType;
  title: string;
  description?: ReactNode;
  /** Shown in Guided mode only: what to do next, in one or two sentences. */
  guidance?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  guidance,
  actions,
  className,
}: EmptyStateProps) {
  return (
    <div className={cn("flex h-full flex-col items-center justify-center p-8 text-center", className)}>
      {Icon && <Icon className="mb-3 size-7 text-subtle compact:size-5" aria-hidden />}
      <h3 className="text-balance font-semibold text-lg">{title}</h3>
      {description && <p className="mt-1.5 max-w-[46ch] text-pretty text-muted">{description}</p>}
      {guidance && <p className="mt-3 hidden max-w-[46ch] text-pretty text-muted guided:block">{guidance}</p>}
      {actions && <div className="mt-5 flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}

export type BannerTone = "info" | "success" | "warning" | "danger";

const banners: Record<BannerTone, { className: string; icon: IconType }> = {
  info: { className: "bg-accent-soft text-accent-text", icon: Info },
  success: { className: "bg-added-soft text-added", icon: CircleCheck },
  warning: { className: "bg-conflict-soft text-conflict", icon: TriangleAlert },
  danger: { className: "bg-removed-soft text-removed", icon: CircleAlert },
};

export interface BannerProps {
  tone?: BannerTone;
  icon?: IconType;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}

export function Banner({ tone = "info", icon, title, children, actions, onDismiss, className }: BannerProps) {
  const { t } = useTranslation("components");
  const Icon = icon ?? banners[tone].icon;
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 px-pad py-2.5 compact:py-1",
        banners[tone].className,
        className,
      )}
    >
      <Icon className="size-icon shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 basis-52">
        <span className="font-semibold">{title}</span>
        {children && <span className="ml-2 text-fg text-sm">{children}</span>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 text-fg">{actions}</div>}
      {onDismiss && <IconButton icon={X} size="sm" label={t("dismiss")} onClick={onDismiss} />}
    </div>
  );
}

export interface ProgressProps {
  /** 0 to 100, or null when the total is unknown. */
  value: number | null;
  label: string;
  className?: string;
}

export function Progress({ value, label, className }: ProgressProps) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value ?? undefined}
      className={cn("h-1.5 w-full overflow-hidden rounded-full bg-line compact:h-1", className)}
    >
      <div
        className={cn(
          "h-full rounded-full bg-accent",
          value === null
            ? "w-1/3 animate-[indeterminate_1.2s_linear_infinite]"
            : "transition-[width] duration-200",
        )}
        style={value === null ? undefined : { width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </div>
  );
}

/** Placeholder rows with the height of real ones, so content does not jump when it arrives. */
export function SkeletonRows({ count = 8 }: { count?: number }) {
  return (
    <div aria-hidden className="animate-[fade-in_400ms_ease-out_150ms_backwards]">
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: identical static placeholders
        <div key={i} className="flex h-row items-center gap-3 px-pad">
          <div className="size-4 rounded bg-line" />
          <div className="h-2.5 rounded bg-line" style={{ width: `${68 - ((i * 17) % 40)}%` }} />
        </div>
      ))}
    </div>
  );
}

/** For a query that failed: what happened, what it means, and a way to try again. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation("components");
  const normalized = normalizeError(error);
  const { title, help } = describeError(normalized);
  return (
    <EmptyState
      icon={CircleAlert}
      title={title}
      description={
        <>
          {help}
          {normalized.detail && (
            <code className="mt-3 block max-h-40 select-text overflow-auto whitespace-pre-wrap rounded-control bg-sunken p-3 text-left text-sm">
              {normalized.detail}
            </code>
          )}
        </>
      }
      actions={
        onRetry && (
          <Button icon={RotateCw} onClick={onRetry}>
            {t("retry")}
          </Button>
        )
      }
    />
  );
}
