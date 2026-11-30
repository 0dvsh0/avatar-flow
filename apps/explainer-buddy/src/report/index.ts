// Barrel: Session_Report computation, schema and view.
export {};
export {
  ConceptOutcomeSchema,
  PlanEntryReportSchema,
  SessionReportSchema,
  TerminalStateSchema,
  formatReviewTime,
  isMasteredOutcome,
  parseSessionReportJson,
  sessionReportToJson,
  sessionReportToMarkdown,
  type PlanEntryReport,
  type SessionReport,
} from "./reportSchema.js";
export {
  FALLBACK_PRESET_ID,
  MAX_TAKEAWAYS,
  MIN_TAKEAWAYS,
  TAKEAWAY_MAX_CHARS,
  buildTakeaways,
  clipTakeaway,
  computeSessionReport,
  terminalStateOf,
  type SessionReportContext,
  type SessionReportInput,
} from "./sessionReport.js";
export { OUTCOME_LABELS } from "./reportSchema.js";
export {
  SESSION_REPORT_JSON_MIME,
  SESSION_REPORT_MARKDOWN_MIME,
  browserDownloadEnv,
  downloadReportFile,
  sessionReportBaseName,
  sessionReportDownloads,
  type DownloadEnv,
  type ReportFile,
  type SessionReportDownloads,
} from "./reportDownloads.js";
export { SessionReportView, type SessionReportViewProps } from "./SessionReportView.js";
