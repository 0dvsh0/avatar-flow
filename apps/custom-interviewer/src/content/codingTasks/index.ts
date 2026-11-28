import { instantiate, type TaskTemplate } from "./templates.js";
import { displayName, loadTotal, sumPositive, withDefaults } from "./templatesData.js";
import type { CodeLanguage, CodingTask } from "./types.js";

export type { BugInjection, CodeLanguage, CodingTask, DefectClass, TestCase } from "./types.js";
export { editReplacing } from "./templates.js";

export const CODING_CATEGORIES = [
  "frontend",
  "backend",
  "data",
  "mobile",
  "infrastructure",
  "testing",
  "security",
  "generalist",
] as const;

const CODE_LANGUAGES: readonly CodeLanguage[] = ["typescript", "javascript"];

/** Each category resolves to one template; templates are reused across categories. */
const CATEGORY_TEMPLATE: Record<(typeof CODING_CATEGORIES)[number], TaskTemplate> = {
  frontend: displayName,
  backend: loadTotal,
  data: sumPositive,
  mobile: displayName,
  infrastructure: withDefaults,
  testing: withDefaults,
  security: displayName,
  generalist: sumPositive,
};

export const CODING_TASKS: readonly CodingTask[] = CODE_LANGUAGES.flatMap((lang) =>
  CODING_CATEGORIES.map((cat) => instantiate(CATEGORY_TEMPLATE[cat], lang, cat)),
);

/** Resolves the bundled Coding_Task; unknown categories fall back to `generalist`. */
export function getCodingTask(codeLanguage: CodeLanguage, category: string): CodingTask {
  const exact = CODING_TASKS.find((t) => t.codeLanguage === codeLanguage && t.category === category);
  if (exact) return exact;
  return CODING_TASKS.find((t) => t.codeLanguage === codeLanguage && t.category === "generalist")!;
}
