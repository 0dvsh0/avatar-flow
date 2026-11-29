// Pure, Node-testable export helper for the Scorecard view (Requirement 13.10).
import { ScorecardSchema, scorecardToMarkdown, type Scorecard } from "./scorecardSchema.js";

export interface ScorecardDownloads {
  json: string;
  markdown: string;
  filenames: { json: string; markdown: string };
}

export const SCORECARD_JSON_MIME = "application/json";
export const SCORECARD_MARKDOWN_MIME = "text/markdown";

/** Serializes a Scorecard to schema-valid JSON and Markdown. Throws if the Scorecard is invalid. */
export function scorecardDownloads(scorecard: Scorecard): ScorecardDownloads {
  const valid = ScorecardSchema.parse(scorecard);
  return {
    json: `${JSON.stringify(valid, null, 2)}\n`,
    markdown: scorecardToMarkdown(valid),
    filenames: {
      json: `interview-scorecard-${valid.verdict.toLowerCase()}.json`,
      markdown: `interview-scorecard-${valid.verdict.toLowerCase()}.md`,
    },
  };
}
