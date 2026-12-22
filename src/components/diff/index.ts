/**
 * The viewer of differences. It displays the types of git-core and never calls the backend: what the user
 * asks for goes through callbacks. Import it from a lazily loaded view, not from "@/components".
 */
export { readContextFrom } from "./context";
export { FileDiffView, type FileDiffViewProps } from "./FileDiffView";
export { ImageDiff, type ImageDiffProps } from "./ImageDiff";
export { canCompareImages } from "./images";
export { useDiffOptions, useDiffPreferences } from "./preferences";
export {
  type ContextRange,
  type DiffAction,
  type LineAnchor,
  type LineAnchorKey,
  lineAnchorKey,
} from "./types";
