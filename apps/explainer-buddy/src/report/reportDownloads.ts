// Browser-side Session_Report downloads (Requirement 14.8). Mirrors
// `apps/custom-interviewer/src/scorecard/scorecardDownloads.ts` plus the Blob/object-URL download it does inline.
// The files are generated in the browser and handed to the user through a temporary anchor; nothing is uploaded
// (Req 19.1). The DOM steps sit behind `DownloadEnv`, so the helper runs in Node tests without a DOM.
import { sessionReportToJson, sessionReportToMarkdown, SessionReportSchema, type SessionReport } from "./reportSchema.js";

export const SESSION_REPORT_JSON_MIME = "application/json;charset=utf-8";
export const SESSION_REPORT_MARKDOWN_MIME = "text/markdown;charset=utf-8";

/** One downloadable file. */
export interface ReportFile {
  filename: string;
  mime: string;
  content: string;
}

export interface SessionReportDownloads {
  json: ReportFile;
  markdown: ReportFile;
}

/**
 * Base filename from fixed-vocabulary fields only (never the document title), for example
 * `study-session-report-session-complete-incomplete`.
 */
export function sessionReportBaseName(report: SessionReport): string {
  const state = report.terminalState.toLowerCase().replace(/_/g, "-");
  return `study-session-report-${state}${report.incomplete ? "-incomplete" : ""}`;
}

/** Serializes a Session_Report to schema-valid JSON and Markdown files. Throws if the report is invalid. */
export function sessionReportDownloads(report: SessionReport): SessionReportDownloads {
  const valid = SessionReportSchema.parse(report);
  const base = sessionReportBaseName(valid);
  return {
    json: { filename: `${base}.json`, mime: SESSION_REPORT_JSON_MIME, content: sessionReportToJson(valid) },
    markdown: { filename: `${base}.md`, mime: SESSION_REPORT_MARKDOWN_MIME, content: sessionReportToMarkdown(valid) },
  };
}

/** The browser operations a download needs; injected in tests. */
export interface DownloadEnv {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
  /** Creates a temporary `<a href download>`, clicks it and removes it. */
  clickAnchor(href: string, filename: string): void;
}

/** `DownloadEnv` backed by `URL` and `document`. Call only in a browser. */
export function browserDownloadEnv(): DownloadEnv {
  return {
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
    clickAnchor: (href, filename) => {
      const a = document.createElement("a");
      a.href = href;
      a.download = filename;
      a.rel = "noopener";
      document.body.appendChild(a);
      try {
        a.click();
      } finally {
        a.remove();
      }
    },
  };
}

/** Saves `file` through a Blob object URL and a temporary anchor, then revokes the URL, even when the click throws. */
export function downloadReportFile(file: ReportFile, env: DownloadEnv = browserDownloadEnv()): void {
  const url = env.createObjectURL(new Blob([file.content], { type: file.mime }));
  try {
    env.clickAnchor(url, file.filename);
  } finally {
    env.revokeObjectURL(url);
  }
}
