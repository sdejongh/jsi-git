import { AlignJustify, Columns2, FileCode2, Image, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WhitespaceMode } from "@/bindings/WhitespaceMode";
import { useSettings } from "@/stores/settings";
import { Button, IconButton } from "../Button";
import { Menu } from "../Menu";
import { Segmented } from "../Toggle";
import type { MenuEntry } from "../types";
import { useDiffPreferences } from "./preferences";

const whitespaceModes: WhitespaceMode[] = ["show", "ignoreAtLineEnd", "ignoreAmount", "ignoreAll"];
const tabSizes = [2, 4, 8] as const;

export interface DiffToolbarProps {
  /** Whether the content is text, which has the view options. */
  hasText: boolean;
  /** Whether both versions can be put side by side: a file in conflict has no such view. */
  canSplit: boolean;
  /** Whether the panel is wide enough for that. */
  hasRoom: boolean;
  /** Set when the file is both text and an image. */
  display?: "code" | "image" | undefined;
  onDisplayChange: (display: "code" | "image") => void;
  /** Colours are off because the difference is long. */
  isTooLongForColours: boolean;
}

export function DiffToolbar({
  hasText,
  canSplit,
  hasRoom,
  display,
  onDisplayChange,
  isTooLongForColours,
}: DiffToolbarProps) {
  const { t } = useTranslation("diff");
  const [preferences, setPreferences] = useDiffPreferences();
  const isCompact = useSettings((state) => state.mode === "compact");
  const split = canSplit && hasRoom && preferences.view === "split";

  const toggle = (
    id: "wrap" | "showWhitespace" | "syntaxColours",
    values: Partial<MenuEntry & { type: "item" }> = {},
  ): MenuEntry => ({
    id,
    label: t(`options.${id}`),
    checked: preferences[id],
    onSelect: () => setPreferences({ [id]: !preferences[id] }),
    ...values,
  });
  const entries: MenuEntry[] = [
    // The buttons are hidden in a narrow panel: the choice stays possible here, for when there is room.
    ...(canSplit && !hasRoom
      ? [
          {
            id: "split",
            label: t("view.split"),
            hint: t("view.needsRoom"),
            icon: Columns2,
            checked: preferences.view === "split",
            onSelect: () => setPreferences({ view: preferences.view === "split" ? "unified" : "split" }),
          },
          { type: "separator" as const, id: "view" },
        ]
      : []),
    toggle("wrap"),
    toggle("showWhitespace"),
    toggle(
      "syntaxColours",
      isTooLongForColours ? { disabled: true, checked: false, hint: t("options.tooLong") } : {},
    ),
    { type: "separator", id: "more" },
    {
      id: "whitespace",
      label: t("options.whitespace"),
      children: whitespaceModes.map((mode) => ({
        id: mode,
        label: t(`whitespace.${mode}`),
        checked: preferences.whitespace === mode,
        onSelect: () => setPreferences({ whitespace: mode }),
      })),
    },
    {
      id: "tabSize",
      label: t("options.tabSize"),
      children: tabSizes.map((tabSize) => ({
        id: String(tabSize),
        label: t("options.columns", { count: tabSize }),
        checked: preferences.tabSize === tabSize,
        onSelect: () => setPreferences({ tabSize }),
      })),
    },
  ];

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {display && (
        <Segmented
          label={t("display.label")}
          value={display}
          onValueChange={onDisplayChange}
          iconOnly
          options={[
            { value: "code", label: t("display.code"), icon: FileCode2 },
            { value: "image", label: t("display.image"), icon: Image },
          ]}
        />
      )}
      {hasText && (
        <>
          {canSplit && hasRoom && (
            <Segmented
              label={t("view.label")}
              value={split ? "split" : "unified"}
              onValueChange={(view) => setPreferences({ view })}
              iconOnly
              options={[
                { value: "unified", label: t("view.unified"), icon: AlignJustify },
                { value: "split", label: t("view.split"), icon: Columns2 },
              ]}
            />
          )}
          <Menu
            align="end"
            entries={entries}
            trigger={
              hasRoom && !isCompact ? (
                <Button size="sm" variant="ghost" icon={SlidersHorizontal}>
                  {t("options.label")}
                </Button>
              ) : (
                <IconButton icon={SlidersHorizontal} size="sm" label={t("options.label")} tooltip={false} />
              )
            }
          />
        </>
      )}
    </div>
  );
}
