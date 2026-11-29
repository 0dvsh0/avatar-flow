// Barrel for the scorecard module.
export { computeScorecard, type ScorecardContext } from "./computeScorecard.js";
export { ScorecardView, type ScorecardViewProps } from "./ScorecardView.js";
export {
  scorecardDownloads,
  SCORECARD_JSON_MIME,
  SCORECARD_MARKDOWN_MIME,
  type ScorecardDownloads,
} from "./scorecardDownloads.js";
export {
  ScorecardSchema,
  ScorecardCompetencyRowSchema,
  scorecardToMarkdown,
  buildTakeaways,
  SCORECARD_CODE_FIX_WEIGHT,
  TAKEAWAY_MAX_CHARS,
  MIN_TAKEAWAYS,
  MAX_TAKEAWAYS,
  type Scorecard,
  type ScorecardCompetencyRow,
} from "./scorecardSchema.js";
