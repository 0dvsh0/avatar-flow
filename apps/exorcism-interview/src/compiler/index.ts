// Public API of the JD_Compiler (also imported by the Scaffolder_MCP tool).
export {
  compile,
  deriveRoleTitle,
  personaIdForMode,
  HAUNTED_PERSONA_ID,
  REALISTIC_PERSONA_ID,
  type CompileErrorCode,
  type CompileResult,
  type InterviewSpec,
} from "./compile.js";
export { normalizeJdText } from "./normalize.js";
export { matchSkills, selectCompetencies, type Competency, type SkillMatch } from "./matchSkills.js";
export {
  buildScenarioGraph,
  type BuildGraphResult,
  type CodeLanguage,
  type CompileSettings,
  type InterviewMode,
} from "./buildGraph.js";
export { screenInjection, normalizeForScreen } from "./injectionScreen.js";
export type { Seniority } from "./skillLexicon.js";
export {
  BEHAVIOURAL_LEXICON,
  HR_ROUND_IDS,
  getBehaviouralEntry,
  matchBehaviours,
  roundSizes,
  selectBehaviouralCompetencies,
  type BehaviouralEntry,
  type InterviewRound,
} from "./behavioural.js";
