import { CircleAlert, CircleCheck, Info, Undo2, X } from "lucide-react";
import { Toast as Primitive } from "radix-ui";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Button, IconButton } from "./Button";
import { cn } from "./cn";

export interface ToastOptions {
  title: string;
  description?: string;
  tone?: "info" | "success" | "danger";
  /** Adds an Undo button and keeps the toast on screen longer. */
  onUndo?: () => void;
  /** The repository whose next push takes the Undo button away: others may have the commit from then on. */
  untilPushed?: string;
  /** Another action, such as the fix for an error. */
  action?: { label: string; onSelect: () => void };
  /** Milliseconds; Infinity keeps the toast until it is dismissed. */
  duration?: number;
}

interface ToastItem extends ToastOptions {
  id: number;
}

let nextId = 1;

const useToasts = create<{ items: ToastItem[] }>(() => ({ items: [] }));

/** Shows a short message. Text must be translated. Returns a function that removes it. */
export function toast(options: ToastOptions): () => void {
  const id = nextId++;
  if (options.onUndo) retireUndo();
  useToasts.setState((state) => ({ items: [...state.items.slice(-3), { ...options, id }] }));
  return () => dismiss(id);
}

/**
 * Takes the Undo button off the messages on screen. Undoing always acts on the latest operation, so the
 * button of an older message would undo something else than what it says.
 */
export function retireUndo(): void {
  useToasts.setState((state) => ({ items: state.items.map(({ onUndo: _, ...item }) => item) }));
}

/** The same, for what a push made public. */
export function retirePushed(repoId: string): void {
  useToasts.setState((state) => ({
    items: state.items.map(({ onUndo, ...item }) =>
      item.untilPushed === repoId ? item : { ...item, onUndo },
    ),
  }));
}

function dismiss(id: number) {
  useToasts.setState((state) => ({ items: state.items.filter((item) => item.id !== id) }));
}

const icons = { info: Info, success: CircleCheck, danger: CircleAlert };
const iconTone = { info: "text-accent-text", success: "text-added", danger: "text-danger" };

function defaultDuration({ onUndo, action, tone }: ToastOptions): number {
  if (onUndo || action) return 12_000;
  return tone === "danger" ? 10_000 : 4_500;
}

/** Removes them all. For tests: they outlive what showed them. */
export const clearToasts = () => useToasts.setState({ items: [] });

/** Rendered once by the shell. */
export function Toaster() {
  const { t } = useTranslation("components");
  const items = useToasts((state) => state.items);
  return (
    <Primitive.Provider swipeDirection="right" label={t("notification")}>
      {items.map((item) => {
        const tone = item.tone ?? "info";
        const Icon = icons[tone];
        return (
          <Primitive.Root
            key={item.id}
            duration={item.duration ?? defaultDuration(item)}
            type={tone === "danger" ? "foreground" : "background"}
            onOpenChange={(open) => !open && dismiss(item.id)}
            className="flex animate-[toast-in_180ms_ease-out] items-start gap-3 rounded-panel border border-line bg-raised p-3.5 pr-2.5 shadow-raised data-[swipe=move]:translate-x-(--radix-toast-swipe-move-x) compact:p-2.5"
          >
            <Icon className={cn("mt-0.5 size-[18px] shrink-0", iconTone[tone])} aria-hidden />
            <div className="min-w-0 flex-1">
              <Primitive.Title className="break-words font-medium">{item.title}</Primitive.Title>
              {item.description && (
                <Primitive.Description className="mt-0.5 line-clamp-4 break-words text-muted text-sm">
                  {item.description}
                </Primitive.Description>
              )}
              {item.action && (
                <Primitive.Action asChild altText={item.action.label}>
                  <Button size="sm" className="mt-2.5" onClick={item.action.onSelect}>
                    {item.action.label}
                  </Button>
                </Primitive.Action>
              )}
            </div>
            {item.onUndo && (
              <Primitive.Action asChild altText={t("undo")}>
                <Button size="sm" icon={Undo2} onClick={item.onUndo}>
                  {t("undo")}
                </Button>
              </Primitive.Action>
            )}
            <Primitive.Close asChild>
              <IconButton icon={X} label={t("close")} size="sm" tooltip={false} />
            </Primitive.Close>
          </Primitive.Root>
        );
      })}
      <Primitive.Viewport className="fixed right-4 bottom-4 z-50 flex w-[400px] max-w-[calc(100vw-32px)] flex-col gap-2 outline-none compact:bottom-8" />
    </Primitive.Provider>
  );
}
