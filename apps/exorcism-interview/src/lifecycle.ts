/**
 * Session lifecycle and Memory_Store integration (Req 7.10, 14.1-14.5, 14.7, 14.8, 15.1, 15.2, 15.4,
 * 15.5, 18.3, 18.4).
 *
 * Every side effect goes through injected dependencies, so the lifecycle runs against fakes in tests.
 * Nothing here logs or stores JD_Text, Candidate_Code or transcript text.
 */
import type { FsmSnapshot, MemoryStore } from "@avatar-flow/core";
import { STATE_IDS, CODE_FIX_NODE_ID } from "./compiler/buildGraph.js";
import type { InterviewSpec } from "./compiler/index.js";
import type { InterviewEventLog, InterviewEventLogEntry } from "./eventLog.js";
import { buildTakeaways, computeScorecard, type Scorecard, type ScorecardContext } from "./scorecard/computeScorecard.js";

export const DUE_CONCEPTS_LIMIT = 10;
export const MAX_ERROR_PATTERNS = 10;
export const CONCEPT_PREFIX = "interview:";

type ReviewRating = "again" | "hard" | "good";
type RubricStatus = "unverified" | "partial" | "verified";

/** The Memory_Store methods the lifecycle uses (`retrieveEpisodicTopK` belongs to the context supplier). */
export type LifecycleMemory = Pick<MemoryStore, "getDueConcepts" | "recordMasteryOutcome" | "commitSessionSummary">;

export type LifecycleNoticeCode = "MEMORY_RECORD_FAILED" | "MEMORY_SUMMARY_FAILED" | "MEMORY_DUE_FAILED" | "NO_SCORECARD";

/** Non-blocking notice shown by the app; the Scorecard view is never withheld because of it. */
export interface LifecycleNotice {
  code: LifecycleNoticeCode;
  message: string;
}

export interface LifecycleDeps {
  memory: LifecycleMemory;
  eventLog: InterviewEventLog;
  /** Epoch milliseconds. */
  now: () => number;
  /** Session id used for `commitSessionSummary`. */
  sessionId: () => string;
  /** Sends a WORLD_EVENT through the Workspace_Bridge / Runtime. */
  emitWorldEvent: (subtype: string, payload: Record<string, unknown>) => void | Promise<void>;
  /** Terminates the Code_Sandbox. */
  terminateSandbox: () => void | Promise<void>;
  /** Clears Candidate_Code from browser memory. */
  clearCandidateCode: () => void;
  /** Clears app data in localStorage, sessionStorage and IndexedDB. */
  clearAppStorage: () => void | Promise<void>;
  notify: (notice: LifecycleNotice) => void;
}

export type SessionOutcome =
  | { kind: "scorecard"; scorecard: Scorecard; notices: LifecycleNotice[] }
  | { kind: "no_scorecard"; reason: "early_end" | "runtime_error"; notices: LifecycleNotice[] };

export interface DueCompetency {
  competencyId: string;
  label: string;
  nextReviewMs: number;
}

export function ratingForStatus(status: RubricStatus): ReviewRating {
  return status === "verified" ? "good" : status === "partial" ? "hard" : "again";
}

export function conceptIdFor(competencyId: string): string {
  return `${CONCEPT_PREFIX}${competencyId}`;
}

function uniqueCapped(patterns: readonly string[]): string[] {
  return [...new Set(patterns)].slice(0, MAX_ERROR_PATTERNS);
}

/**
 * `hesitation` / `rambling` patterns per Competency (Req 14.3). A signal counts for a Competency when it
 * occurs in an assessable state (CORE_PROBE or SYSTEM_DEEP_DIVE) while the Competency is not yet verified,
 * using the latest logged FSM snapshot.
 */
export function signalPatternsByCompetency(
  log: readonly InterviewEventLogEntry[],
  competencyIds: readonly string[],
): Map<string, string[]> {
  const out = new Map<string, Set<string>>(competencyIds.map((id) => [id, new Set<string>()]));
  let stateId: string | null = null;
  let rubric: Record<string, RubricStatus> = {};
  for (const e of log) {
    if (e.kind === "fsm_snapshot") {
      stateId = e.snapshot.stateId;
      rubric = e.snapshot.rubric;
      continue;
    }
    if (e.kind !== "world_event") continue;
    const pattern = e.subtype === "candidate_hesitation" ? "hesitation" : e.subtype === "candidate_ramble" ? "rambling" : null;
    if (pattern === null || (stateId !== STATE_IDS.coreProbe && stateId !== STATE_IDS.deepDive)) continue;
    for (const id of competencyIds) if (rubric[id] !== "verified") out.get(id)!.add(pattern);
  }
  return new Map([...out].map(([id, s]) => [id, [...s]]));
}

export class InterviewLifecycle<TInputs> {
  private inputs: TInputs | null = null;
  private ended = false;

  constructor(private readonly deps: LifecycleDeps) {}

  /**
   * Starts a Session: remembers the Interview_Inputs for Retry (memory only) and reads due concepts with
   * limit 10 (Req 14.5). Returns due concepts that match a Competency, ordered by next review ascending.
   * A Memory_Store failure yields an empty list and a non-blocking notice.
   */
  async start(inputs: TInputs, spec: InterviewSpec): Promise<DueCompetency[]> {
    this.inputs = structuredClone(inputs);
    this.ended = false;
    try {
      const due = await this.deps.memory.getDueConcepts(this.deps.now(), DUE_CONCEPTS_LIMIT);
      const byId = new Map(spec.competencies.map((c) => [conceptIdFor(c.id), c]));
      return due
        .filter((n) => n.conceptId.startsWith(CONCEPT_PREFIX) && byId.has(n.conceptId))
        .sort((a, b) => a.nextReviewMs - b.nextReviewMs)
        .map((n) => {
          const c = byId.get(n.conceptId)!;
          return { competencyId: c.id, label: c.label, nextReviewMs: n.nextReviewMs };
        });
    } catch {
      this.notice({ code: "MEMORY_DUE_FAILED", message: "Review reminders are unavailable. The interview continues without them." }, []);
      return [];
    }
  }

  /**
   * Terminal_State reached (Req 14.1-14.4, 14.7, 18.3): emits `interview_ended`, computes the Scorecard,
   * records one outcome per Competency plus `code-fix`, and commits the summary. Memory failures are retried
   * once and then reported as non-blocking notices; the Scorecard is always returned.
   */
  async onTerminal(
    finalSnapshot: FsmSnapshot,
    spec: InterviewSpec,
    context: ScorecardContext & { defectClass?: string | null } = {},
  ): Promise<SessionOutcome> {
    if (this.ended) throw new Error("SESSION_ALREADY_ENDED");
    const notices: LifecycleNotice[] = [];
    const scorecard = computeScorecard(finalSnapshot, spec, this.deps.eventLog.entries(), context);
    this.ended = true;

    try {
      await this.deps.emitWorldEvent("interview_ended", { kind: "interview_ended", verdict: scorecard.verdict });
    } catch {
      // The Scorecard does not depend on the event delivery.
    }

    const now = this.deps.now();
    const signals = signalPatternsByCompetency(
      this.deps.eventLog.entries(),
      scorecard.competencies.map((c) => c.competencyId),
    );
    let recordFailed = false;
    for (const row of scorecard.competencies) {
      const ok = await this.withOneRetry(() =>
        this.deps.memory.recordMasteryOutcome(
          conceptIdFor(row.competencyId),
          ratingForStatus(row.status),
          now,
          uniqueCapped(signals.get(row.competencyId) ?? []),
        ),
      );
      recordFailed ||= !ok;
    }
    let fixOk = true;
    if (spec.graph.rubric.some((n) => n.id === CODE_FIX_NODE_ID)) {
      fixOk = await this.withOneRetry(() =>
        this.deps.memory.recordMasteryOutcome(
          conceptIdFor(CODE_FIX_NODE_ID),
          scorecard.codeFix.status === "verified" ? "good" : "again",
          now,
          uniqueCapped(context.defectClass ? [context.defectClass] : []),
        ),
      );
    }
    if (recordFailed || !fixOk) {
      this.notice({ code: "MEMORY_RECORD_FAILED", message: "Some practice progress could not be saved. Your Scorecard is unaffected." }, notices);
    }

    const summaryOk = await this.withOneRetry(() =>
      this.deps.memory.commitSessionSummary(this.deps.sessionId(), buildTakeaways(scorecard)),
    );
    if (!summaryOk) {
      this.notice({ code: "MEMORY_SUMMARY_FAILED", message: "The session summary could not be saved. Your Scorecard is unaffected." }, notices);
    }
    return { kind: "scorecard", scorecard, notices };
  }

  /** End pressed before a Terminal_State (Req 14.8, 15.1): no Scorecard, no outcome. */
  onEarlyEnd(): SessionOutcome {
    this.ended = true;
    const notices: LifecycleNotice[] = [];
    this.notice({ code: "NO_SCORECARD", message: "The interview ended early. No Scorecard was produced." }, notices);
    return { kind: "no_scorecard", reason: "early_end", notices };
  }

  /** Runtime error or lost required sensor (Req 15.4): the Client_Shell shows the error; no Scorecard. */
  onRuntimeError(): SessionOutcome {
    this.ended = true;
    return { kind: "no_scorecard", reason: "runtime_error", notices: [] };
  }

  /** Retry on the Scorecard view (Req 15.2): the previous Interview_Inputs, or null if none were kept. */
  retry(): TInputs | null {
    return this.inputs === null ? null : structuredClone(this.inputs);
  }

  /** Leaving the Scorecard view (Req 15.5, 18.4): sandbox terminated, code and event log cleared. */
  async leaveScorecard(): Promise<void> {
    try {
      await this.deps.terminateSandbox();
    } finally {
      this.deps.clearCandidateCode();
      this.deps.eventLog.clear();
    }
  }

  /** Purge request (Req 18.4): session data and app storage are cleared, retained inputs are dropped. */
  async purge(): Promise<void> {
    try {
      await this.leaveScorecard();
    } finally {
      this.inputs = null;
      await this.deps.clearAppStorage();
    }
  }

  private async withOneRetry(call: () => Promise<unknown>): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await call();
        return true;
      } catch {
        // retry once, then give up
      }
    }
    return false;
  }

  private notice(n: LifecycleNotice, into: LifecycleNotice[]): void {
    into.push(n);
    this.deps.notify(n);
  }
}
