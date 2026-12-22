import type { BlobContent } from "@/bindings/BlobContent";
import type { FileDiff } from "@/bindings/FileDiff";

const imageExtension = /\.(png|apng|jpe?g|jfif|gif|webp|avif|bmp|ico|svg)$/i;

/** Whether reading both versions of the file, to give them as `sides`, would show an image. */
export function canCompareImages({ path, content }: FileDiff): boolean {
  return imageExtension.test(path) && ["binary", "text", "tooLarge"].includes(content.type);
}

/** The content as a file for an `<img>`, or null if it cannot be one. */
export function toImageBlob({ data, mime }: BlobContent): Blob | null {
  if (!mime.startsWith("image/") || data.type === "tooLarge") return null;
  if (data.type === "text") return new Blob([data.text], { type: mime });
  const binary = atob(data.base64);
  return new Blob([Uint8Array.from(binary, (character) => character.charCodeAt(0))], { type: mime });
}

const units = ["byte", "kilobyte", "megabyte", "gigabyte"];

export function formatBytes(bytes: number, language: string): string {
  const power = bytes < 1000 ? 0 : Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3));
  return new Intl.NumberFormat(language, {
    style: "unit",
    unit: units[power],
    unitDisplay: power === 0 ? "long" : "short",
    maximumFractionDigits: power === 0 ? 0 : 1,
  }).format(bytes / 1000 ** power);
}
