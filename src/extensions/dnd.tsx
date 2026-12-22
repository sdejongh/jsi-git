import {
  type CollisionDetection,
  closestCenter,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useDndContext,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import i18n from "i18next";
import { type HTMLAttributes, type ReactNode, type Ref, useRef, useState } from "react";
import { Menu } from "@/components/Menu";
import type { MenuEntry } from "@/components/types";
import { getAppContext, guard } from "./actions";
import { getRegistry } from "./registry";
import type { AnyDropAction, Targets, TargetType } from "./types";

interface DragData<K extends TargetType = TargetType> {
  type: K;
  target: Targets[K];
  /** Drawn under the pointer. */
  preview?: ReactNode;
}

const isTargetData = (data: unknown): data is DragData =>
  typeof data === "object" && data !== null && "type" in data && "target" in data;

/** The actions features offer when `source` is dropped on `target`, in the current mode. */
export function dropActionsFor(source: DragData, target: DragData): AnyDropAction[] {
  const ctx = getAppContext();
  return getRegistry().dropActions.filter(
    (action) =>
      action.source === source.type &&
      action.target === target.type &&
      (action.modes === undefined || action.modes.includes(ctx.mode)) &&
      (action.when?.(source.target, target.target, ctx) ?? true),
  );
}

interface DragProps extends HTMLAttributes<HTMLElement> {
  ref: Ref<HTMLElement>;
}

/**
 * Makes an element draggable as a target. Spread `props` on it. `id` must be unique on screen, and the same
 * as the one given to useDropTarget when an element is both, so that it cannot be dropped on itself.
 */
export function useDragSource<K extends TargetType>(
  type: K,
  target: Targets[K],
  { id, preview, disabled }: { id: string; preview?: ReactNode; disabled?: boolean },
): { props: DragProps; dragging: boolean } {
  const possible = getRegistry().dropActions.some((action) => action.source === type);
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: `drag:${id}`,
    data: { type, target, preview } satisfies DragData<K>,
    disabled: disabled || !possible,
  });
  return { props: { ref: setNodeRef, ...listeners }, dragging: isDragging };
}

/** Makes an element accept drops. `accepts` is true while something that can be dropped here is dragged. */
export function useDropTarget<K extends TargetType>(
  type: K,
  target: Targets[K],
  { id }: { id: string },
): { ref: Ref<HTMLElement>; over: boolean; accepts: boolean } {
  const { active } = useDndContext();
  const { setNodeRef, isOver } = useDroppable({
    id: `drop:${id}`,
    data: { type, target } satisfies DragData<K>,
  });
  const source: unknown = active?.data.current;
  const accepts =
    isTargetData(source) &&
    active?.id !== `drag:${id}` &&
    dropActionsFor(source, { type, target } as unknown as DragData).length > 0;
  return { ref: setNodeRef, over: isOver && accepts, accepts };
}

/** The element under the pointer first; the closest one for the keyboard and for sorting past an edge. */
const detectCollisions: CollisionDetection = (args) => {
  const inside = pointerWithin(args);
  return inside.length > 0 ? inside : closestCenter(args);
};

interface PendingDrop {
  x: number;
  y: number;
  entries: MenuEntry[];
}

export interface DragDropProviderProps {
  /** Handles drags that reorder the shell itself. Returns true when it did. */
  onReorder: (event: DragEndEvent) => boolean;
  children: ReactNode;
}

/** The single drag and drop context of the window. A feature may nest its own for an internal reorder. */
export function DragDropProvider({ onReorder, children }: DragDropProviderProps) {
  const [pending, setPending] = useState<PendingDrop | null>(null);
  const [preview, setPreview] = useState<ReactNode>(null);
  const lastCheck = useRef<Parameters<CollisionDetection>[0]>(null);
  const released = useRef<{ x: number; y: number }>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    setPreview((active.data.current as Partial<DragData>)?.preview ?? null);
    released.current = null;
    if (activatorEvent instanceof KeyboardEvent) return;
    const onRelease = ({ clientX: x, clientY: y }: PointerEvent) => {
      released.current = { x, y };
    };
    window.addEventListener("pointerup", onRelease, { capture: true, once: true });
  };

  /** What is really under the pointer: after a quick move, `event.over` is still the target of before it. */
  const dropped = (event: DragEndEvent) => {
    const args = lastCheck.current;
    if (!args || !released.current) return event.over;
    const [hit] = detectCollisions({ ...args, pointerCoordinates: released.current });
    return args.droppableContainers.find((container) => container.id === hit?.id) ?? null;
  };

  const onDragEnd = (event: DragEndEvent) => {
    setPreview(null);
    if (onReorder(event)) return;
    const source: unknown = event.active.data.current;
    const over = dropped(event);
    const target: unknown = over?.data.current;
    if (!isTargetData(source) || !isTargetData(target)) return;
    if (String(event.active.id).slice("drag:".length) === String(over?.id).slice("drop:".length)) return;
    const entries = dropActionsFor(source, target).map<MenuEntry>((action) => ({
      id: action.id,
      label: i18n.t(action.title, action.values?.(source.target, target.target) ?? {}),
      icon: action.icon,
      onSelect: () => void guard(null, () => action.run(source.target, target.target, getAppContext())),
    }));
    if (entries.length === 0) return;
    const start = event.activatorEvent as Partial<PointerEvent>;
    setPending({ x: (start.clientX ?? 0) + event.delta.x, y: (start.clientY ?? 0) + event.delta.y, entries });
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={(args) => {
        lastCheck.current = args;
        return detectCollisions(args);
      }}
      onDragStart={onDragStart}
      onDragCancel={() => setPreview(null)}
      onDragEnd={onDragEnd}
    >
      {children}
      <DragOverlay dropAnimation={null}>
        {preview && (
          <div className="inline-flex w-max max-w-72 items-center gap-2 rounded-control border border-focus bg-raised px-3 py-1.5 shadow-raised">
            {preview}
          </div>
        )}
      </DragOverlay>
      {pending && (
        <Menu
          open
          onOpenChange={(open) => !open && setPending(null)}
          entries={pending.entries}
          trigger={
            <span
              aria-hidden
              className="pointer-events-none fixed"
              style={{ left: pending.x, top: pending.y }}
            />
          }
        />
      )}
    </DndContext>
  );
}
