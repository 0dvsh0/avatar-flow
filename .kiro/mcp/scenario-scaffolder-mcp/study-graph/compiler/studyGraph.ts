// Study_Graph_Compiler (Requirement 4, design "Study_Graph_Compiler"). A pure function of the
// Extracted_Document and the maximum concept count: no LLM, clock, random source, network,
// storage or global mutable state (Requirements 4.1, 4.2). Imports only this app, the Core_Package
// (through `injectionScreen.ts`) and the standard library, so the Scaffolder_MCP tool runs it offline.
import { isValidNormalizedBBox } from "../extraction/bbox.js";
import type { ExtractedDocument } from "../extraction/types.js";
import { conceptKey, containsKey, keySlug } from "./conceptKey.js";
import { detectConcepts, readingOrderItems, sliceSections, type DocItem } from "./headings.js";
import { screenInjection } from "./injectionScreen.js";
import {
  MAX_ANCHORS,
  MAX_CONCEPTS_LIMIT,
  MAX_PREREQUISITES,
  SUMMARY_MAX_CHARS,
  type SourceAnchor,
  type StudyConcept,
  type StudyGraph,
} from "./schemas.js";

/** Requirement 4.5: default maximum concept count. */
export const MAX_CONCEPTS_DEFAULT = 40;

export type StudyGraphError = { ok: false; code: "STUDY_GRAPH_EMPTY" };
export type StudyGraphResult = { ok: true; graph: StudyGraph } | StudyGraphError;

const EMPTY: StudyGraphError = { ok: false, code: "STUDY_GRAPH_EMPTY" };

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A sentence end: `.`, `!` or `?`, optional closing quotes or brackets, then whitespace or the end of the text. */
const SENTENCE_END = /[.!?]["'\u201D\u2019)\]]*(?=\s|$)/g;

/**
 * Requirement 4.7: the text cut at the last sentence end within `max` characters (UTF-16 code
 * units, matching the schema length check), or at `max` characters when no sentence end exists.
 * A hard cut never splits a surrogate pair; trailing whitespace is dropped.
 */
export function cutSummary(text: string, max: number = SUMMARY_MAX_CHARS): string {
  if (text.length <= max) return text;
  let cut = -1;
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = (m.index ?? 0) + m[0].length;
    if (end > max) break;
    cut = end;
  }
  if (cut > 0) return text.slice(0, cut);
  let hard = max;
  const code = text.charCodeAt(hard - 1);
  if (code >= 0xd800 && code <= 0xdbff) hard -= 1;
  return text.slice(0, hard).trimEnd();
}

/** Requirement 4.5: an integer in [1, 500]; a non-finite value falls back to the default of 40. */
function clampMaxConcepts(value: number): number {
  if (!Number.isFinite(value)) return MAX_CONCEPTS_DEFAULT;
  return Math.min(MAX_CONCEPTS_LIMIT, Math.max(1, Math.floor(value)));
}

const itemText = (item: DocItem): string => (item.kind === "figure" ? "" : item.block.text);

/** Requirement 4.6: `-2`, `-3`, ... in document order until the id is unused. */
function uniqueId(base: string, used: Set<string>): string {
  let id = base;
  for (let k = 2; used.has(id); k++) id = `${base}-${k}`;
  used.add(id);
  return id;
}

/**
 * Requirement 4.1: compiles a Study_Graph, keeping at most `maxConcepts` Study_Concepts in
 * document order (Requirement 4.5). Returns `{ ok: false, code: "STUDY_GRAPH_EMPTY" }` and never
 * throws when no Study_Concept is found or the input is malformed (Requirement 4.11).
 */
export function compileStudyGraph(doc: ExtractedDocument, maxConcepts: number = MAX_CONCEPTS_DEFAULT): StudyGraphResult {
  try {
    return compile(doc, clampMaxConcepts(maxConcepts));
  } catch {
    return EMPTY;
  }
}

function compile(doc: ExtractedDocument, maxConcepts: number): StudyGraphResult {
  const items = readingOrderItems(doc);
  const { concepts: detected } = detectConcepts(doc, items);
  // Sections are sliced over every detected heading, so a heading dropped by the cap still ends
  // the section before it.
  const sections = sliceSections(items, detected).slice(0, maxConcepts);
  if (sections.length === 0) return EMPTY;

  const used = new Set<string>();
  const keys: string[] = [];
  const concepts: StudyConcept[] = [];

  sections.forEach(({ concept, items: body }, index) => {
    const n = index + 1;

    // Requirement 4.7: the summary is the leading text of the section body; the heading text is excluded.
    let summary = cutSummary(collapse(body.map(itemText).filter((t) => t.length > 0).join(" ")));
    // Requirement 4.8: each flagged field is replaced on its own, so a flagged body does not
    // rename a clean heading. The id derives from the screened title, so a flagged title never
    // reaches a Study_Concept id, Rubric_Node id or Mastery_Node id.
    let title = concept.title;
    if (screenInjection(summary).flagged) summary = "";
    if (screenInjection(title).flagged) title = `Section ${n}`;

    const key = conceptKey(title);
    const id = uniqueId(key.length > 0 ? key : `concept-${n}`, used);

    // Requirement 4.9: an earlier concept A is a prerequisite of B when A's Concept_Key occurs as
    // a whole token sequence in the key of B's Concept_Section text (heading included). The section
    // text uses the uncut slug `keySlug`: cutting it to the 48-character Concept_Key length would
    // keep only the first few words of the section and make prerequisite detection useless.
    const sectionText = [concept.heading ? concept.heading.block.text : "", ...body.map(itemText)].join(" ");
    const sectionKey = keySlug(sectionText);
    const nearest: number[] = [];
    for (let a = index - 1; a >= 0 && nearest.length < MAX_PREREQUISITES; a--) {
      const k = keys[a]!;
      // The substring check is a cheap necessary condition for the token-sequence match.
      if (k.length > 0 && sectionKey.includes(k) && containsKey(sectionKey, k)) nearest.push(a);
    }
    const prerequisites = nearest.reverse().map((a) => concepts[a]!.id);

    // Requirement 4.10: the heading Text_Block, then at most 7 Equation_Blocks and Figure_Regions
    // of the section in reading order. Items without a valid Normalized_BBox are skipped (Requirement 4.15).
    const anchorItems: { item: DocItem; kind: SourceAnchor["kind"] }[] = [];
    if (concept.heading && isValidNormalizedBBox(concept.heading.block.bbox)) {
      anchorItems.push({ item: concept.heading, kind: "heading" });
    }
    const extras = body.filter(
      (i) =>
        (i.kind === "equation" && isValidNormalizedBBox(i.block.bbox)) ||
        (i.kind === "figure" && isValidNormalizedBBox(i.figure.bbox)),
    );
    for (const item of extras.slice(0, MAX_ANCHORS - 1)) {
      anchorItems.push({ item, kind: item.kind === "figure" ? "figure" : "equation" });
    }
    const anchors: SourceAnchor[] = anchorItems.map(({ item, kind }, a) => {
      const box = item.kind === "figure" ? item.figure.bbox : item.block.bbox;
      return {
        id: `${id}-a${a}`,
        docId: doc.docId,
        page: item.page,
        bbox: { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 },
        kind,
      };
    });

    // Source pages: the heading page and every page the section touches, ascending.
    const pages = new Set<number>([concept.page, ...body.map((i) => i.page)]);
    const sourcePages = [...pages].sort((x, y) => x - y);

    keys.push(key);
    concepts.push({ id, title, summary, prerequisites, sourcePages, anchors });
  });

  return { ok: true, graph: { docId: doc.docId, title: doc.title, concepts } };
}
