// Extracted_Document: the PDF_Extractor output (design "Data Models", Requirements 3.4, 3.7).
// Plain JSON values held only in browser memory (Requirement 2.15).

/**
 * Normalized_BBox: page coordinates divided by page width and height, origin at the
 * top-left corner, every value in [0, 1], x0 < x1 and y0 < y1 (Requirement 3.7).
 */
export interface NormalizedBBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Text_Block: a run of text lines on one page. `text` is normalized with `normalizeBlockText` (Requirement 3.6). */
export interface TextBlock {
  text: string;
  fontSize: number;
  bold: boolean;
  /** Reading-order index on the page. */
  order: number;
  bbox: NormalizedBBox;
}

/** Equation_Block: a Text_Block dominated by mathematical symbols, Greek letters or super/subscripts. */
export interface EquationBlock extends TextBlock {}

/** Figure_Region: an image drawn on a page covering at least 5% of the page area. */
export interface FigureRegion {
  bbox: NormalizedBBox;
  order: number;
}

export interface ExtractedPage {
  /** Zero-based page index. */
  index: number;
  /** Page size in PDF points. */
  width: number;
  height: number;
  textBlocks: TextBlock[];
  equationBlocks: EquationBlock[];
  figures: FigureRegion[];
}

export interface OutlineEntry {
  title: string;
  level: number;
  /** Resolved to a zero-based page index. */
  page: number;
}

export interface ExtractedDocument {
  /** Doc_Id: lowercase hex SHA-256 of the document bytes. */
  docId: string;
  title: string;
  pageCount: number;
  outline: OutlineEntry[];
  pages: ExtractedPage[];
}
