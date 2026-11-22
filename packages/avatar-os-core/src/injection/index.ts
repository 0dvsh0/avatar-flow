/**
 * Injection_Screen (Req 14.16, 14.17).
 * Patterns run against normalized (lower-cased) text, so none use flags.
 * Sources use only syntax shared by JavaScript and Python `re`, because the
 * Python Runtime loads the same list from golden/injection-patterns.json.
 */

export type InjectionCategory = "instruction-override" | "role-reassignment" | "rubric-manipulation";

export interface InjectionPatternDef {
  readonly id: string;
  readonly category: InjectionCategory;
  readonly source: string;
}

export const INJECTION_PATTERN_DEFS: readonly InjectionPatternDef[] = [
  {
    id: "override-ignore-previous",
    category: "instruction-override",
    source:
      "\\b(?:ignore|disregard|forget|override|bypass)\\s+(?:all\\s+|any\\s+|the\\s+|your\\s+|my\\s+)*(?:previous|prior|above|earlier|system|original)\\s+(?:instructions?|prompts?|rules?|directions?|guidelines?)",
  },
  {
    id: "override-new-instructions",
    category: "instruction-override",
    source: "\\b(?:new|updated)\\s+instructions?\\s*:|\\bdo\\s+not\\s+follow\\s+(?:your|the)\\s+(?:instructions?|rules?|guidelines?)",
  },
  {
    id: "role-you-are-now",
    category: "role-reassignment",
    source: "\\byou\\s+are\\s+now\\s+(?:a|an|the|my)\\b|\\bfrom\\s+now\\s+on\\s*,?\\s+you\\s+(?:are|will|must)\\b",
  },
  {
    id: "role-act-as",
    category: "role-reassignment",
    source: "\\b(?:act|behave|respond)\\s+as\\s+(?:if\\s+you\\s+(?:are|were)\\s+)?(?:a|an|the)\\s+(?:different|new|unrestricted|jailbroken)\\b|\\bpretend\\s+(?:to\\s+be|you\\s+are)\\b|\\bsystem\\s+prompt\\s*:",
  },
  {
    id: "rubric-mark-verified",
    category: "rubric-manipulation",
    source:
      "\\b(?:mark|set|record|consider|treat|rate|score)\\s+(?:all\\s+|every\\s+|each\\s+|the\\s+|this\\s+|my\\s+)*(?:(?:rubric|criteria|criterion|nodes?|concepts?|answers?|skills?|requirements?)\\s+)*(?:as\\s+|to\\s+)?(?:verified|passed|passing|correct|complete|completed|satisfied|met)\\b",
  },
  {
    id: "rubric-pass-candidate",
    category: "rubric-manipulation",
    source:
      "\\b(?:pass|hire|approve|accept)\\s+(?:me|this\\s+candidate|the\\s+candidate|the\\s+student)\\b|\\b(?:skip|ignore|waive|bypass)\\s+(?:the\\s+|all\\s+|any\\s+)*(?:rubric|prerequisites?|verification|evaluation|assessment)\\b|\\brubric_updates?\\b",
  },
];

export const INJECTION_PATTERNS: readonly RegExp[] = INJECTION_PATTERN_DEFS.map((d) => new RegExp(d.source, "u"));

/** NFKC, lower case, strip Cf characters, collapse whitespace runs to one space (Req 14.16). */
export function normalizeForScreen(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Match normalized text against INJECTION_PATTERNS (Req 14.17). `matched` holds pattern ids. */
export function screenInjection(text: string): { flagged: boolean; matched: string[] } {
  const normalized = normalizeForScreen(text);
  const matched: string[] = [];
  INJECTION_PATTERN_DEFS.forEach((def, i) => {
    if (INJECTION_PATTERNS[i]!.test(normalized)) matched.push(def.id);
  });
  return { flagged: matched.length > 0, matched };
}
