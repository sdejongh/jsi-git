import { Blend, Columns2, Contrast, ImageOff, SplitSquareHorizontal } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BlobContent } from "@/bindings/BlobContent";
import type { DiffSides } from "@/bindings/DiffSides";
import { type ImageComparison, useSettings } from "@/stores/settings";
import { cn } from "../cn";
import { Explain } from "../Explain";
import { EmptyState } from "../Feedback";
import { Segmented } from "../Toggle";
import { formatBytes, toImageBlob } from "./images";
import { useDiffPreferences } from "./preferences";
import type { Side } from "./types";

interface Size {
  width: number;
  height: number;
}

/**
 * An address for the bytes. The image is only ever the source of an `<img>`, where the scripts and links of
 * an SVG do nothing: it must never be inserted in the page.
 */
function useImageUrl(content: BlobContent | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const blob = content && toImageBlob(content);
    if (!blob) {
      setUrl(null);
      return;
    }
    const created = URL.createObjectURL(blob);
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [content]);
  return url;
}

export interface ImageDiffProps {
  /** Both versions, from `diff::sides`. */
  sides: DiffSides;
  /** Names the images for screen readers. */
  name: string;
}

export function ImageDiff({ sides, name }: ImageDiffProps) {
  const { t, i18n } = useTranslation("diff");
  const [{ imageComparison }, setPreferences] = useDiffPreferences();
  const mode = useSettings((state) => state.mode);
  const urls = { old: useImageUrl(sides.old), new: useImageUrl(sides.new) };
  const [sizes, setSizes] = useState<Partial<Record<Side, Size>>>({});
  const [failed, setFailed] = useState<Partial<Record<Side, boolean>>>({});
  const [position, setPosition] = useState(50);
  const present = (["old", "new"] as const).filter((side) => sides[side]);
  const usable = present.filter((side) => urls[side] && !failed[side]);
  const canOverlay = usable.length === 2 && sizes.old !== undefined && sizes.new !== undefined;
  const comparison: ImageComparison = canOverlay ? imageComparison : "sideBySide";

  const image = (side: Side, className?: string, style?: CSSProperties) => (
    <img
      key={side}
      src={urls[side] ?? undefined}
      alt={t(`image.${side}Alt`, { name })}
      draggable={false}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
        setSizes((current) => ({ ...current, [side]: { width: naturalWidth, height: naturalHeight } }))
      }
      onError={() => setFailed((current) => ({ ...current, [side]: true }))}
      className={className}
      style={style}
    />
  );
  const caption = (side: Side) => {
    const content = sides[side] as BlobContent;
    const size = sizes[side];
    return (
      <figcaption className="flex flex-wrap items-baseline justify-center gap-x-2 text-sm">
        <span className={cn("font-medium", side === "old" ? "text-removed" : "text-added")}>
          {t(present.length === 2 ? `image.${side}` : side === "old" ? "image.removed" : "image.added")}
        </span>
        <span className="tabular text-muted">
          {size?.width ? `${size.width} × ${size.height} · ` : ""}
          {formatBytes(content.size, i18n.language)}
        </span>
      </figcaption>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {usable.length === 2 && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-line border-b px-pad py-2 compact:py-1">
          <Segmented
            label={t("image.comparison")}
            iconOnly={mode === "compact"}
            value={comparison}
            onValueChange={(value) => setPreferences({ imageComparison: value })}
            options={[
              { value: "sideBySide", label: t("image.sideBySide"), icon: Columns2 },
              { value: "swipe", label: t("image.swipe"), icon: SplitSquareHorizontal },
              { value: "onion", label: t("image.onion"), icon: Blend },
              { value: "difference", label: t("image.difference"), icon: Contrast },
            ]}
          />
          {(comparison === "swipe" || comparison === "onion") && (
            <label className="flex min-w-40 flex-1 items-center gap-2 text-muted text-sm">
              <span className="shrink-0">{t("image.old")}</span>
              <input
                type="range"
                min={0}
                max={100}
                value={position}
                aria-label={t(comparison === "swipe" ? "image.swipePosition" : "image.onionOpacity")}
                onChange={(event) => setPosition(event.target.valueAsNumber)}
                className="min-w-0 flex-1 accent-(--accent)"
              />
              <span className="shrink-0">{t("image.new")}</span>
            </label>
          )}
          <Explain className="basis-full">{t(`image.${comparison}Help`)}</Explain>
        </div>
      )}
      <section
        aria-label={t("image.label", { name })}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable from the keyboard
        tabIndex={0}
        className="@container min-h-0 flex-1 overflow-auto bg-canvas p-pad focus-visible:-outline-offset-2"
      >
        {comparison === "sideBySide" ? (
          <div
            className={cn(
              "grid min-h-full items-center gap-pad",
              present.length === 2 && "@min-[520px]:grid-cols-2",
            )}
          >
            {present.map((side) => (
              <figure key={side} className="flex min-w-0 flex-col items-center gap-2">
                {urls[side] && !failed[side] ? (
                  <Frame size={sizes[side]} reference={largest(sizes)}>
                    {image(side, "block size-full")}
                  </Frame>
                ) : (
                  <Unavailable content={sides[side] as BlobContent} failed={failed[side] ?? false} />
                )}
                {caption(side)}
              </figure>
            ))}
          </div>
        ) : (
          <div className="flex min-h-full flex-col items-center justify-center gap-3">
            <Frame size={largest(sizes)} reference={largest(sizes)}>
              <Overlay
                comparison={comparison}
                position={position}
                share={(side) => shareOf(sizes[side], largest(sizes))}
                image={image}
              />
            </Frame>
            <div className="flex flex-wrap justify-center gap-x-6 gap-y-1">
              {caption("old")}
              {caption("new")}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function largest(sizes: Partial<Record<Side, Size>>): Size | undefined {
  const known = [sizes.old, sizes.new].filter((size) => size !== undefined);
  if (known.length === 0) return undefined;
  return {
    width: Math.max(...known.map((size) => size.width)),
    height: Math.max(...known.map((size) => size.height)),
  };
}

/** Both versions keep the same scale, from the same corner, so that a change of size shows. */
function shareOf(size: Size | undefined, whole: Size | undefined): CSSProperties {
  if (!size || !whole) return {};
  return { width: `${(size.width / whole.width) * 100}%`, height: `${(size.height / whole.height) * 100}%` };
}

/** Keeps the proportions, fits the panel, and enlarges icons, which would be specks at their real size. */
function Frame({
  size,
  reference,
  children,
}: {
  size: Size | undefined;
  /** The largest version, which decides the scale. */
  reference: Size | undefined;
  children: React.ReactNode;
}) {
  // Until it is loaded, and for an SVG without dimensions.
  const { width, height } = size?.width && size.height ? size : { width: 300, height: 300 };
  const largestSide = Math.max(reference?.width || width, reference?.height || height);
  const zoom = largestSide <= 128 ? Math.floor(256 / largestSide) : 1;
  return (
    <div
      className={cn(
        "checkerboard relative border border-line",
        zoom > 1 && "[&_img]:[image-rendering:pixelated]",
      )}
      style={{
        aspectRatio: `${width} / ${height}`,
        width: `min(100%, ${width * zoom}px, calc(56vh * ${width / height}))`,
      }}
    >
      {children}
    </div>
  );
}

function Overlay({
  comparison,
  position,
  share,
  image,
}: {
  comparison: ImageComparison;
  position: number;
  share: (side: Side) => CSSProperties;
  image: (side: Side, className?: string, style?: CSSProperties) => React.ReactNode;
}) {
  const layer = "absolute top-0 left-0 block";
  if (comparison === "difference") {
    return (
      // Isolated on black: identical pixels cancel out, what differs shines.
      <div className="absolute inset-0 isolate bg-[black]">
        {image("old", layer, share("old"))}
        {image("new", cn(layer, "mix-blend-difference"), share("new"))}
      </div>
    );
  }
  if (comparison === "onion") {
    return (
      <>
        {image("old", layer, { ...share("old"), opacity: 1 - position / 100 })}
        {image("new", layer, { ...share("new"), opacity: position / 100 })}
      </>
    );
  }
  return (
    <>
      <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}>
        {image("old", layer, share("old"))}
      </div>
      <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${position}%)` }}>
        {image("new", layer, share("new"))}
      </div>
      <div
        aria-hidden
        className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-accent"
        style={{ left: `${position}%` }}
      />
    </>
  );
}

function Unavailable({ content, failed }: { content: BlobContent; failed: boolean }) {
  const { t } = useTranslation("diff");
  const reason = content.isLfsPointer
    ? "lfs"
    : content.data.type === "tooLarge"
      ? "tooLarge"
      : failed
        ? "failed"
        : "notImage";
  return (
    <EmptyState
      icon={ImageOff}
      title={t(`image.unavailable.${reason}`)}
      description={t(`image.unavailable.${reason}Help`)}
      className="h-auto"
    />
  );
}
