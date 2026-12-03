// Scorecard view (Requirements 13.10, 15.2). Plain DOM and CSS only.
import { useMemo } from "react";
import {
  SCORECARD_JSON_MIME,
  SCORECARD_MARKDOWN_MIME,
  scorecardDownloads,
} from "./scorecardDownloads.js";
import { SCORECARD_CODE_FIX_WEIGHT, buildTakeaways, type Scorecard } from "./scorecardSchema.js";
import "./ScorecardView.css";

export interface ScorecardViewProps {
  scorecard: Scorecard;
  onRetry: () => void;
}

function download(content: string, mime: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function ScorecardView({ scorecard, onRetry }: ScorecardViewProps) {
  const exports = useMemo(() => scorecardDownloads(scorecard), [scorecard]);
  const takeaways = useMemo(() => buildTakeaways(scorecard), [scorecard]);
  const s = scorecard;

  return (
    <section className="sc-view" aria-label="Interview scorecard">
      <h2 className="sc-title">
        Interview Scorecard{" "}
        <span className={`sc-verdict sc-verdict--${s.verdict.toLowerCase()}`} data-testid="sc-verdict">
          {s.verdict}
        </span>
      </h2>

      <dl className="sc-summary">
        <dt>Mode</dt>
        <dd>{s.mode}</dd>
        <dt>Duration</dt>
        <dd>{s.durationSec} s</dd>
        <dt>Total score</dt>
        <dd>{s.totalScorePct}%</dd>
        <dt>Max tension</dt>
        <dd>{s.maxTension.toFixed(2)}</dd>
        <dt>Hesitations</dt>
        <dd>{s.counts.hesitation}</dd>
        <dt>Gaze-away</dt>
        <dd>{s.counts.gazeAway}</dd>
        <dt>Rambles</dt>
        <dd>{s.counts.ramble}</dd>
      </dl>

      <table className="sc-table">
        <thead>
          <tr>
            <th>Competency</th>
            <th>Status</th>
            <th>Weight</th>
            <th>Turns at partial+</th>
            <th>Points</th>
          </tr>
        </thead>
        <tbody>
          {s.competencies.map((c) => (
            <tr key={c.competencyId}>
              <td>{c.label}</td>
              <td>{c.status}</td>
              <td>{c.weight}</td>
              <td>{c.partialOrHigherTurns}</td>
              <td>{c.points}</td>
            </tr>
          ))}
          <tr className="sc-codefix">
            <td>Code fix{s.codeFix.bugInjectionId ? ` (${s.codeFix.bugInjectionId})` : ""}</td>
            <td>{s.codeFix.status}</td>
            <td>{SCORECARD_CODE_FIX_WEIGHT}</td>
            <td>{s.codeFix.runCount} runs</td>
            <td>{s.codeFix.points}</td>
          </tr>
        </tbody>
      </table>

      <h3>Weak areas</h3>
      {s.weakAreas.length === 0 ? (
        <p>None.</p>
      ) : (
        <ul className="sc-weak">
          {s.weakAreas.map((w) => (
            <li key={w.competencyId}>
              <strong>{w.label}</strong>: {w.followUpProbe}
            </li>
          ))}
        </ul>
      )}

      <h3>Takeaways</h3>
      <ul className="sc-takeaways">
        {takeaways.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>

      <div className="sc-actions">
        <button
          type="button"
          onClick={() => download(exports.json, SCORECARD_JSON_MIME, exports.filenames.json)}
        >
          Download JSON
        </button>
        <button
          type="button"
          onClick={() => download(exports.markdown, SCORECARD_MARKDOWN_MIME, exports.filenames.markdown)}
        >
          Download Markdown
        </button>
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      </div>
    </section>
  );
}
