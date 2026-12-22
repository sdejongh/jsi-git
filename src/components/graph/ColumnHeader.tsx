import { Columns3 } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@/components/Button";
import { Menu } from "@/components/Menu";
import type { Mode } from "@/stores/settings";
import { type ColumnId, columnIds, columnLimits, columnWidth, type Layout, useColumns } from "./columns";

/** The titles of the columns, with handles to resize them and a menu to hide them. */
export function ColumnHeader({ layout, mode }: { layout: Layout; mode: Mode }) {
  const { t } = useTranslation("history");
  const hidden = useColumns((state) => state.hidden);
  const toggle = useColumns((state) => state.toggle);
  const shown: Record<ColumnId, number> = {
    author: layout.authorWidth,
    date: layout.dateWidth,
    hash: layout.hashWidth,
  };
  return (
    <div className="flex h-7 shrink-0 items-center overflow-hidden border-line border-b text-subtle text-xs [scrollbar-gutter:stable] compact:h-6">
      <span className="min-w-0 flex-1 truncate px-pad">{t("columns.message")}</span>
      {columnIds.map(
        (id) =>
          shown[id] > 0 && (
            <span key={id} className="relative flex shrink-0 items-center pl-2" style={{ width: shown[id] }}>
              <Resizer id={id} mode={mode} />
              {(id !== "author" || layout.author === "full") && (
                <span className="truncate">{t(`columns.${id}`)}</span>
              )}
            </span>
          ),
      )}
      <Menu
        align="end"
        trigger={<IconButton icon={Columns3} size="sm" label={t("columns.choose")} className="mx-0.5 h-5" />}
        entries={columnIds.map((id) => ({
          id,
          label: t(`columns.${id}`),
          checked: !hidden.includes(id),
          onSelect: () => toggle(id),
        }))}
      />
    </div>
  );
}

function Resizer({ id, mode }: { id: ColumnId; mode: Mode }) {
  const { t } = useTranslation("history");
  const width = useColumns((state) => columnWidth(id, mode, state.widths));
  const resize = useColumns((state) => state.resize);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const move = (event: PointerEvent) => {
    // The handle is on the left edge: moving it left widens the column.
    if (drag.current) resize(id, drag.current.width + drag.current.x - event.clientX);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable separator is a widget, not a rule
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("columns.resize", { column: t(`columns.${id}`) })}
      aria-valuenow={width}
      aria-valuemin={columnLimits[id].min}
      aria-valuemax={columnLimits[id].max}
      tabIndex={0}
      onKeyDown={(event: KeyboardEvent) => {
        const step = event.key === "ArrowLeft" ? 8 : event.key === "ArrowRight" ? -8 : 0;
        if (step === 0) return;
        event.preventDefault();
        resize(id, width + step);
      }}
      onPointerDown={(event) => {
        drag.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={() => {
        drag.current = null;
      }}
      className="absolute inset-y-0 left-0 w-1.5 cursor-col-resize border-line border-l hover:border-focus focus-visible:border-focus focus-visible:border-l-2"
    />
  );
}
