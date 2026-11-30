// Zod schema for a Normalized_BBox (Requirement 3.7, 4.15). Pure, no I/O.
import { z } from "zod";
import { isValidNormalizedBBox } from "./bbox.js";
import type { NormalizedBBox } from "./types.js";

const unit = z.number().finite().min(0).max(1);

/**
 * Strict Normalized_BBox schema: `{ x0, y0, x1, y1 }` with every value in [0, 1], x0 < x1 and
 * y0 < y1 (top-left origin). Rejects unknown keys.
 */
export const NormalizedBBoxSchema: z.ZodType<NormalizedBBox> = z
  .strictObject({ x0: unit, y0: unit, x1: unit, y1: unit })
  .refine(isValidNormalizedBBox, { message: "Normalized_BBox requires x0 < x1 and y0 < y1" });
