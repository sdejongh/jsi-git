import { type ComponentProps, createContext, useContext } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { cn } from "./cn";

const Orientation = createContext<"horizontal" | "vertical">("horizontal");

export interface PaneGroupProps extends Omit<ComponentProps<typeof Group>, "id"> {
  /** Identifies the layout in local storage. Include the mode when the panes differ between modes. */
  id: string;
}

/**
 * Resizable panes whose sizes are remembered.
 * `<PaneGroup id="x"><Pane id="a" /><PaneSeparator /><Pane id="b" /></PaneGroup>`
 */
export function PaneGroup({ id, orientation = "horizontal", children, ...rest }: PaneGroupProps) {
  const layout = useDefaultLayout({
    id: `panes:${id}`,
    storage: localStorage,
    onlySaveAfterUserInteractions: true,
  });
  return (
    <Orientation.Provider value={orientation}>
      <Group orientation={orientation} {...layout} {...rest}>
        {children}
      </Group>
    </Orientation.Provider>
  );
}

/** Sizes: a number is pixels, "30%" is relative. */
export function Pane({ className, ...rest }: ComponentProps<typeof Panel>) {
  return <Panel className={cn("flex min-h-0 min-w-0 flex-col", className)} {...rest} />;
}

export function PaneSeparator({ label, className }: { label?: string; className?: string }) {
  const orientation = useContext(Orientation);
  return (
    <Separator
      aria-label={label}
      className={cn(
        "relative shrink-0 bg-line outline-none transition-colors hover:bg-line-control data-[separator=active]:bg-focus data-[separator=focus]:bg-focus",
        orientation === "horizontal" ? "w-px" : "h-px",
        className,
      )}
    />
  );
}
