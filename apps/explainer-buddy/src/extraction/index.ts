// Barrel: PDF_Extractor and its locally bundled pdfjs-dist configuration.
// `pdfjsBrowserAssets.ts` is loaded on demand by `loadPdfjs()` in the browser only.
export {
  PDFJS_DIST_VERSION,
  detectPdfjsEnvironment,
  loadPdfjs,
  nodePdfjsAssets,
  type PdfjsAssetLocations,
  type PdfjsAssetParams,
  type PdfjsEnvironment,
  type PdfjsModule,
  type PdfjsRuntime,
} from "./pdfjsAssets.js";
export type {
  EquationBlock,
  ExtractedDocument,
  ExtractedPage,
  FigureRegion,
  NormalizedBBox,
  OutlineEntry,
  TextBlock,
} from "./types.js";
export {
  isValidNormalizedBBox,
  toNormalizedBBox,
  unionBBox,
  type PageRect,
  type RectOrigin,
} from "./bbox.js";
export { normalizeBlockText } from "./normalizeText.js";
export {
  EQUATION_MIN_CHARS,
  EQUATION_MIN_RATIO,
  FIGURE_MIN_AREA_RATIO,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_PAGES,
  extractDocument,
  extractErrorMessage,
  extractFromBytes,
  hasPdfSignature,
  isEquationText,
  pageCapMessage,
  sha256Hex,
  type ExtractErrorCode,
  type ExtractFromBytesOptions,
  type ExtractOptions,
  type ExtractResult,
  type PageCapNotice,
} from "./pdfExtractor.js";
