// Normalized_BBox helpers (Requirement 3.7). Pure functions, no I/O.
import type { NormalizedBBox } from "./types.js";

/** A rectangle in page units (PDF points or viewport pixels); corners may be in any order. */
export interface PageRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Origin of the input rectangle. PDF user space (`getTextContent` transforms, image CTMs)
 * is `bottom-left`; a pdfjs viewport rectangle is `top-left`.
 */
export type RectOrigin = "bottom-left" | "top-left";

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Converts a page rectangle to a Normalized_BBox with the origin at the top-left corner.
 * Corners are reordered, values are clamped to [0, 1], and `null` is returned when the
 * page size is not positive, an input is not finite, or the clamped box has zero area.
 */
export function toNormalizedBBox(
  rect: PageRect,
  pageWidth: number,
  pageHeight: number,
  origin: RectOrigin = "bottom-left",
): NormalizedBBox | null {
  const values = [rect.x0, rect.y0, rect.x1, rect.y1, pageWidth, pageHeight];
  if (!values.every(Number.isFinite) || pageWidth <= 0 || pageHeight <= 0) return null;

  const nx0 = clamp01(Math.min(rect.x0, rect.x1) / pageWidth);
  const nx1 = clamp01(Math.max(rect.x0, rect.x1) / pageWidth);
  const lowY = Math.min(rect.y0, rect.y1) / pageHeight;
  const highY = Math.max(rect.y0, rect.y1) / pageHeight;
  // Flip the y axis for bottom-left input so that y0 is the top edge.
  const ny0 = clamp01(origin === "bottom-left" ? 1 - highY : lowY);
  const ny1 = clamp01(origin === "bottom-left" ? 1 - lowY : highY);

  const box: NormalizedBBox = { x0: nx0, y0: ny0, x1: nx1, y1: ny1 };
  return isValidNormalizedBBox(box) ? box : null;
}

/** True when every value is a finite number in [0, 1], x0 < x1 and y0 < y1. */
export function isValidNormalizedBBox(box: NormalizedBBox): boolean {
  const { x0, y0, x1, y1 } = box;
  const inUnit = (v: number): boolean => Number.isFinite(v) && v >= 0 && v <= 1;
  return inUnit(x0) && inUnit(y0) && inUnit(x1) && inUnit(y1) && x0 < x1 && y0 < y1;
}

/** Smallest Normalized_BBox containing every box; `null` for an empty list. */
export function unionBBox(boxes: readonly NormalizedBBox[]): NormalizedBBox | null {
  const [first, ...rest] = boxes;
  if (first === undefined) return null;
  let { x0, y0, x1, y1 } = first;
  for (const b of rest) {
    if (b.x0 < x0) x0 = b.x0;
    if (b.y0 < y0) y0 = b.y0;
    if (b.x1 > x1) x1 = b.x1;
    if (b.y1 > y1) y1 = b.y1;
  }
  return { x0, y0, x1, y1 };
}
