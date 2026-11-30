// Session_Report view (Requirements 14.8, 16.1, 16.2, 20.2, 20.3; design "Session_Report").
// Mirrors `apps/custom-interviewer/src/scorecard/ScorecardView.tsx`. Hook-free: the markup is a pure function of
// its props, so tests walk the returned element tree without react-dom.
//
// - `incomplete` reports (End pressed or Runtime error before a Terminal_State, Req 16.1, 16.4) show a text marker.
// - The JSON and Markdown downloads are generated in the browser at click time (Req 14.8) and saved through a Blob
//   object URL and a temporary anchor (`reportDownloads.ts`); nothing is uploaded.
// - Study Again calls `onStudyAgain()`; see `SessionReportViewProps.onStudyAgain`.
//
// Titles from the Study_Document render as React text nodes only, never as HTML or Markdown. Every outcome color
// backs up a text label. Normal flow only; creates no canvas and no GPU context (vram-isolation-rules).
import { OUTCOME_LABELS, formatReviewTime, type PlanEntryReport, type SessionReport } from "./reportSchema.js";
import { downloadReportFile, sessionReportDownloads, type ReportFile } from "./reportDownloads.js";
import styles from "./SessionReportView.module.css";

export interface SessionReportViewProps {
  report: SessionReport;
  /**
   * Called when the Learner presses Study Again (Req 16.2). The host (App_Plugin wiring) returns to the
   * Study_Setup_Form with the previous Study_Inputs filled in and the Extracted_Document kept in browser memory,
   * then clears the Study_Event_Log, Learner_Selections and cards on leaving this view (Req 16.5). Recompiling
   * with unchanged Study_Inputs and an unchanged Weak_Concept list yields a deep-equal Tutor_Spec (Req 16.3).
   */
  onStudyAgain: () => void;
  /** Saves one generated file. Defaults to the browser Blob/object-URL download; injected in tests. */
  download?: (file: ReportFile) => void;
}

const TERMINAL_STATE_TEXT: Readonly<Record<SessionReport["terminalState"], string>> = {
  MASTERED: "Mastered",
  SESSION_COMPLETE: "Session complete",
};

const ORIGIN_TEXT: Readonly<Record<PlanEntryReport["origin"], string>> = {
  target: "Target",
  prerequisite: "Prerequisite",
  review: "Review",
  topic: "Topic",
};

const cx = (...names: (string | undefined | false)[]): string => names.filter(Boolean).join(" ");

function sourceText(r: SessionReport): string {
  if (r.source.mode === "screen") return "Screen share";
  const title = r.source.documentTitle?.trim() ?? "";
  return title === "" ? "PDF document" : title;
}

function titleText(e: PlanEntryReport): string {
  return e.title.trim() === "" ? "(untitled)" : e.title;
}

export function SessionReportView({ report: r, onStudyAgain, download = downloadReportFile }: SessionReportViewProps) {
  return (
    <section className={styles.root} aria-label="Study session report" data-incomplete={r.incomplete ? "true" : "false"}>
      <h2 className={styles.heading}>
        Study Session Report{" "}
        <span className={cx(styles.result, styles[`result-${r.terminalState}`])} data-testid="sr-result" data-terminal={r.terminalState}>
          {TERMINAL_STATE_TEXT[r.terminalState]}
        </span>
      </h2>

      {r.incomplete ? (
        <p className={styles.incomplete} data-testid="sr-incomplete">
          <strong>Incomplete:</strong> this session ended early. Concepts that had not finished are not scored.
        </p>
      ) : null}

      <dl className={styles.summary}>
        <dt>Source</dt>
        <dd data-testid="sr-source">{sourceText(r)}</dd>
        <dt>Tutor</dt>
        <dd>{r.tutorPresetId}</dd>
        <dt>Duration</dt>
        <dd>{r.durationSec} s</dd>
        <dt>Mastered</dt>
        <dd data-testid="sr-mastered">
          {r.masteredCount} of {r.entries.length}
        </dd>
        <dt>PDF selections</dt>
        <dd>{r.counts.pdfSelection}</dd>
        <dt>Screen changes</dt>
        <dd>{r.counts.screenMajorChange}</dd>
      </dl>

      <table className={styles.table}>
        <caption className={styles.caption}>Concepts</caption>
        <thead>
          <tr>
            <th scope="col">Concept</th>
            <th scope="col">Origin</th>
            <th scope="col">Outcome</th>
            <th scope="col">Check turns</th>
            <th scope="col">Hints used</th>
            <th scope="col">Next review</th>
          </tr>
        </thead>
        <tbody>
          {r.entries.map((e, i) => (
            <tr key={i} data-outcome={e.outcome}>
              <th scope="row" className={styles.title}>
                {titleText(e)}
              </th>
              <td>{ORIGIN_TEXT[e.origin]}</td>
              <td className={cx(styles.outcome, styles[`outcome-${e.outcome}`])}>{OUTCOME_LABELS[e.outcome]}</td>
              <td>{e.checkTurns}</td>
              <td>{e.hintsUsed}</td>
              <td>{e.nextReviewMs === null ? "None" : formatReviewTime(e.nextReviewMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className={styles.actions} role="group" aria-label="Report actions">
        <button type="button" onClick={() => download(sessionReportDownloads(r).json)}>
          Download JSON
        </button>
        <button type="button" onClick={() => download(sessionReportDownloads(r).markdown)}>
          Download Markdown
        </button>
        <button type="button" onClick={() => onStudyAgain()}>
          Study Again
        </button>
      </div>
    </section>
  );
}
