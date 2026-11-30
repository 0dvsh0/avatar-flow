/**
 * Session lifecycle and Memory_Store integration (Requirements 8.9, 10.5, 15.1-15.8, 16.1, 16.4, 16.5,
 * 19.4-19.6; design "Session lifecycle and memory", Decisions 3, 4, 5 and 7).
 *
 * Mirrors `apps/custom-interviewer/src/lifecycle.ts`: every side effect goes through injected dependencies, so
 * the lifecycle runs against fakes in tests. Nothing here logs or stores Study_Document text, Learner_Selection
 * text or transcript text (Req 19.6): the logger receives fixed codes, step numbers and Memory_Store error
 * codes only, never titles, summaries or Concept_Keys (a Concept_Key is a slug of a document heading).
 *
 * Concept_Step tracking from the `fsm_snapshot` state sequence (`ConceptStepTracker`):
 * - A Concept_Step is entered when a snapshot's state belongs to step `i` (`explain-i`, `check-i-j`, `hint-i-j`)
 *   and the previous tracked step was different. It ends when a later snapshot's state belongs to another step
 *   or to a terminal state. The Session ending through End or a Runtime error does not end the current step.
 * - Blocked steps: the core FSM takes timeout transitions on Clock_Tick without evaluating guards, so a blocked
 *   Concept_Step (an in-plan prerequisite not `verified`) can still be walked through by timeouts (see
 *   `compiler/buildGraph.ts`). `skipped` is therefore derived from the prerequisite Rubric_Statuses of the
 *   snapshot that entered the step, not from the state sequence alone. A step that the state sequence passes
 *   over (the FSM jumps from step `a` to step `c > a + 1`, or from step `a` to a terminal state) is logged as
 *   entered and exited `skipped` at that moment when its in-plan prerequisites are not all `verified` in the
 *   jumping snapshot. A passed-over step that is not blocked cannot occur with `buildGraph` graphs; it is left
 *   unlogged and the Session_Report falls back to the final snapshot for it.
 * - Outcome at step end, using the rubric of the snapshot that left the step: node `verified` gives `mastered`
 *   (no GUIDED_HINT state visited) or `mastered_with_hints`; otherwise a step blocked at entry gives `skipped`;
 *   otherwise `not_mastered`.
 * - Hints used: the number of distinct `hint-i-j` states visited in the step.
 * - Check-timeout: a `check-i-j` state was left while the step's Rubric_Node is not `verified` in the snapshot
 *   that left it. In a `buildGraph` graph a CHECK_UNDERSTANDING state is left by the mastery fast path (node
 *   `verified`), by an entry-side skip (blocked step, outcome `skipped`, no record) or by its timeout
 *   transition (to `hint-i-j`, the next step's `explain` state or `session-complete`). So leaving a check
 *   state without `verified` in an unblocked step is exactly a timeout.
 *
 * Memory calls:
 * - Start: `loadWeakConcepts` (`getDueConcepts(now, 50)`, `study:` ids only, Req 15.5) runs before the
 *   Plan_Compiler; `loadEpisodicSummary` (`retrieveEpisodicTopK(query, 3)`, Req 15.6) runs after it, because the
 *   query names the Plan_Entry titles. Its text is what the host adds to the Turn_Request memory summary
 *   (the `loadMemorySummary` result of the core FsmHost, like `client/src/runtime/memoryClient.ts`). Errors give
 *   an empty list or summary and a non-blocking notice (Req 15.7).
 * - Each non-skipped step end: one `recordMasteryOutcome` (Req 15.1-15.3). On error a non-blocking notice is
 *   shown and the call is retried once (Req 15.4). Calls are serialized in step order, so the Memory_Store sees
 *   non-decreasing `reviewedAt` values per concept.
 * - Session end: one `commitSessionSummary` with `buildTakeaways` (Req 15.8, Decision 4). It is not retried, so a
 *   Session is never committed twice.
 */
import type { FsmSnapshot, MasteryNode, MemoryStore } from "@avatar-flow/core";
import { stateInfo, type StateInfo } from "./compiler/buildGraph.js";
import { STUDY_CONCEPT_ID_PREFIX, WeakConceptSchema, type PlanEntry, type TutorSpec, type WeakConcept } from "./compiler/schemas.js";
import type { ConceptOutcome, StudyEventLog, TerminalState } from "./eventLog.js";
import {
  buildTakeaways,
  computeSessionReport,
  terminalStateOf,
  type SessionReport,
  type SessionReportContext,
} from "./report/sessionReport.js";
import type { ExplainerWorkspaceStore } from "./workspace/store.js";
import { studyEndedSchema, type StudyEndedPayload } from "./worldEvents.js";

/** Requirement 15.5. */
export const DUE_CONCEPTS_LIMIT = 50;
/** Requirement 15.6. */
export const EPISODIC_K = 3;
/** Requirement 15.1. */
export const CONCEPT_PREFIX = STUDY_CONCEPT_ID_PREFIX;
/** Requirement 15.2 and the core Memory_Store limit. */
export const MAX_ERROR_PATTERNS = 10;
export const ERROR_PATTERN_NEEDED_HINT = "needed-hint";
export const ERROR_PATTERN_CHECK_TIMEOUT = "check-timeout";
/** Each episodic takeaway line in the Turn_Request memory summary. */
export const EPISODIC_LINE_PREFIX = "Earlier takeaway: ";
/** Same bound as the core memory summary (`client/src/runtime/memoryClient.ts`). */
export const MAX_EPISODIC_SUMMARY_CHARS = 2000;
/** Upper bound on the episodic query text. */
export const MAX_EPISODIC_QUERY_CHARS = 2000;
/** Key and database name prefix of app-level browser storage (Req 19.5). */
export const APP_STORAGE_PREFIX = "explainer-buddy";

export type ReviewRating = "again" | "hard" | "good";
type RatedOutcome = Exclude<ConceptOutcome, "skipped">;

/** mastered -> good, mastered_with_hints -> hard, not_mastered -> again (Req 15.1, Property E17). */
export function ratingForOutcome(outcome: RatedOutcome): ReviewRating {
  return outcome === "mastered" ? "good" : outcome === "mastered_with_hints" ? "hard" : "again";
}

export function conceptIdFor(conceptKey: string): string {
  return `${CONCEPT_PREFIX}${conceptKey}`;
}

/** `needed-hint` and `check-timeout`, deduplicated, at most 10 (Req 15.2). */
export function errorPatternsFor(hintsUsed: number, checkTimeout: boolean): string[] {
  const out: string[] = [];
  if (hintsUsed > 0) out.push(ERROR_PATTERN_NEEDED_HINT);
  if (checkTimeout) out.push(ERROR_PATTERN_CHECK_TIMEOUT);
  return out.slice(0, MAX_ERROR_PATTERNS);
}

// ---- Concept_Step tracking ----

type Rubric = Readonly<Record<string, string>>;

/** A Concept_Step that ended (or was passed over), with its derived outcome. */
export interface StepExit {
  step: number;
  entry: PlanEntry;
  outcome: ConceptOutcome;
  hintsUsed: number;
  checkTimeout: boolean;
  /** True when the state sequence passed over the step without entering it. */
  bypassed: boolean;
}

export interface StepObservation {
  /** Steps that ended with this snapshot, in step order (passed-over steps included). */
  exits: StepExit[];
  /** The step entered with this snapshot, if any. */
  entered: { step: number; entry: PlanEntry } | null;
  /** Plan_Entry whose `EXPLAIN_CONCEPT` state was entered with this snapshot (Req 10.5). */
  explainEntered: PlanEntry | null;
  /** Terminal_State entered with this snapshot (first time only). */
  terminalEntered: TerminalState | null;
}

interface ActiveStep {
  step: number;
  entry: PlanEntry;
  blocked: boolean;
  hints: Set<number>;
  checkTimeout: boolean;
}

/** True when an in-plan prerequisite of `entry` is not `verified` in `rubric`. */
export function isBlocked(entry: PlanEntry, plan: readonly PlanEntry[], rubric: Rubric): boolean {
  const inPlan = new Set(plan.map((e) => e.conceptKey));
  return entry.prerequisites.some((p) => p !== entry.conceptKey && inPlan.has(p) && rubric[p] !== "verified");
}

/**
 * Derives Concept_Step entries and exits from the `fsm_snapshot` state sequence (see the module header for the
 * exact rules). Pure apart from its own state; feed every snapshot in arrival order.
 */
export class ConceptStepTracker {
  private lastStateId: string | null = null;
  private lastInfo: StateInfo | null = null;
  private active: ActiveStep | null = null;
  /** Highest step number entered or passed over so far. */
  private cursor = 0;
  private terminal: TerminalState | null = null;

  constructor(private readonly plan: readonly PlanEntry[]) {}

  get currentStep(): number | null {
    return this.active?.step ?? null;
  }

  get terminalState(): TerminalState | null {
    return this.terminal;
  }

  observe(snapshot: Pick<FsmSnapshot, "state_id" | "rubric">): StepObservation {
    const out: StepObservation = { exits: [], entered: null, explainEntered: null, terminalEntered: null };
    const stateId = snapshot.state_id;
    if (stateId === this.lastStateId) return out;
    const rubric: Rubric = snapshot.rubric;
    const prevInfo = this.lastInfo;
    const info = stateInfo(stateId);
    this.lastStateId = stateId;
    this.lastInfo = info;
    if (info === null) return out;

    const n = this.plan.length;
    const isTerminal = info.stage === "MASTERED" || info.stage === "SESSION_COMPLETE";
    const step = !isTerminal && info.step !== undefined && info.step >= 1 && info.step <= n ? info.step : null;
    if (!isTerminal && step === null) return out;

    const active = this.active;
    // A CHECK_UNDERSTANDING state of the active step was left without `verified`: a timeout (module header).
    if (
      active !== null &&
      prevInfo?.stage === "CHECK_UNDERSTANDING" &&
      prevInfo.step === active.step &&
      rubric[active.entry.conceptKey] !== "verified"
    ) {
      active.checkTimeout = true;
    }

    if (active !== null && (isTerminal || step !== active.step)) {
      out.exits.push(this.exitOf(active, rubric));
      this.active = null;
    }

    // Steps passed over by this transition.
    const bypassEnd = isTerminal ? n : step! - 1;
    for (let k = this.cursor + 1; k <= bypassEnd; k++) {
      const entry = this.plan[k - 1]!;
      if (isBlocked(entry, this.plan, rubric)) {
        out.exits.push({ step: k, entry, outcome: "skipped", hintsUsed: 0, checkTimeout: false, bypassed: true });
      }
    }
    if (bypassEnd > this.cursor) this.cursor = bypassEnd;

    if (isTerminal) {
      if (this.terminal === null) {
        this.terminal = info.stage as TerminalState;
        out.terminalEntered = this.terminal;
      }
      return out;
    }

    if (this.active === null) {
      const entry = this.plan[step! - 1]!;
      this.active = { step: step!, entry, blocked: isBlocked(entry, this.plan, rubric), hints: new Set(), checkTimeout: false };
      if (step! > this.cursor) this.cursor = step!;
      out.entered = { step: step!, entry };
    }
    if (info.stage === "GUIDED_HINT" && info.ordinal !== undefined) this.active.hints.add(info.ordinal);
    if (info.stage === "EXPLAIN_CONCEPT") out.explainEntered = this.active.entry;
    return out;
  }

  private exitOf(a: ActiveStep, rubric: Rubric): StepExit {
    const hintsUsed = a.hints.size;
    let outcome: ConceptOutcome;
    if (rubric[a.entry.conceptKey] === "verified") outcome = hintsUsed > 0 ? "mastered_with_hints" : "mastered";
    else if (a.blocked) outcome = "skipped";
    else outcome = "not_mastered";
    return { step: a.step, entry: a.entry, outcome, hintsUsed, checkTimeout: a.checkTimeout, bypassed: false };
  }
}

// ---- Injected dependencies ----

export type LifecycleMemory = Pick<
  MemoryStore,
  "getDueConcepts" | "recordMasteryOutcome" | "retrieveEpisodicTopK" | "commitSessionSummary"
>;

export type LifecycleNoticeCode =
  | "MEMORY_DUE_FAILED"
  | "MEMORY_EPISODIC_FAILED"
  | "MEMORY_RECORD_FAILED"
  | "MEMORY_SUMMARY_FAILED";

/** Non-blocking notice shown by the app; the Session and the Session_Report never wait on it. */
export interface LifecycleNotice {
  code: LifecycleNoticeCode;
  message: string;
}

/** Structured log sink. Receives fixed codes and numbers only (Req 19.6). */
export type LifecycleLogger = (code: string, fields?: Record<string, number | string | boolean>) => void;

/** The `Storage` members the purge uses. */
export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  removeItem(key: string): void;
}

/** The `IDBFactory` members the purge uses. `deleteDatabase` may return an `IDBOpenDBRequest`. */
export interface IndexedDbLike {
  databases?: () => Promise<ReadonlyArray<{ name?: string }>>;
  deleteDatabase(name: string): unknown;
}

export interface AppStorageHandles {
  localStorage?: StorageLike | null;
  sessionStorage?: StorageLike | null;
  indexedDB?: IndexedDbLike | null;
}

/** The browser storages, each null when unavailable (for example in a sandboxed frame). */
export function browserStorageHandles(): AppStorageHandles {
  const read = <T>(get: () => T | undefined): T | null => {
    try {
      return get() ?? null;
    } catch {
      return null;
    }
  };
  const g = globalThis as { localStorage?: StorageLike; sessionStorage?: StorageLike; indexedDB?: IndexedDbLike };
  return {
    localStorage: read(() => g.localStorage),
    sessionStorage: read(() => g.sessionStorage),
    indexedDB: read(() => g.indexedDB),
  };
}

export interface ExplainerLifecycleDeps {
  memory: LifecycleMemory;
  eventLog: StudyEventLog;
  /** Client_Shell clock in Unix epoch milliseconds. */
  now: () => number;
  /** Session id used for `commitSessionSummary`. */
  sessionId: () => string;
  /** Sends a WORLD_EVENT through the Workspace_Bridge / Runtime. */
  emitWorldEvent: (subtype: "study_ended", payload: StudyEndedPayload) => void | Promise<void>;
  notify: (notice: LifecycleNotice) => void;
  workspace: Pick<ExplainerWorkspaceStore, "applyStageEntryHighlight" | "clear">;
  /** Clears Learner_Selections the host keeps outside the workspace store (Req 16.5). */
  clearLearnerSelections?: () => void;
  storage?: AppStorageHandles;
  log?: LifecycleLogger;
}

/** Session facts the Session_Report needs that the Tutor_Spec and snapshots do not carry. */
export type SessionInfo = Pick<SessionReportContext, "sourceMode" | "tutorPresetId" | "documentTitle">;

export type SessionEndReason = "terminal" | "early_end" | "runtime_error";

export interface SessionOutcome {
  reason: SessionEndReason;
  report: SessionReport;
  /** Every notice shown during the Session, in order. */
  notices: LifecycleNotice[];
}

const NOTICE_MESSAGES: Readonly<Record<LifecycleNoticeCode, string>> = {
  MEMORY_DUE_FAILED: "Review reminders are unavailable. The session continues without earlier weak concepts.",
  MEMORY_EPISODIC_FAILED: "Notes from earlier sessions are unavailable. The session continues without them.",
  MEMORY_RECORD_FAILED: "Study progress could not be saved right away. Retrying once; your session continues.",
  MEMORY_SUMMARY_FAILED: "The session summary could not be saved. Your session report is unaffected.",
};

const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Memory_Store error code (`MemoryError.code`) when it is an upper snake code; never the message. */
function errorCodeOf(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" && ERROR_CODE_RE.test(code) ? code : "UNKNOWN_ERROR";
}

/** Episodic query (Req 15.6): the subject, then the Plan_Entry titles, whitespace collapsed. */
export function episodicQuery(subject: string | null | undefined, plan: readonly PlanEntry[]): string {
  const parts = [subject ?? "", ...plan.map((e) => e.title)].map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => t !== "");
  const q = parts.join(" ");
  return q.length <= MAX_EPISODIC_QUERY_CHARS ? q : q.slice(0, MAX_EPISODIC_QUERY_CHARS);
}

/** Subject of the episodic query: the Study_Document title, else the first Study_Topic (Req 15.6). */
export function episodicSubject(info: SessionInfo, plan: readonly PlanEntry[]): string | null {
  if (info.sourceMode === "pdf") {
    const t = typeof info.documentTitle === "string" ? info.documentTitle.trim() : "";
    if (t !== "") return t;
  }
  const topic = plan.find((e) => e.origin === "topic");
  return topic?.title ?? null;
}

// ---- Lifecycle ----

interface ActiveSession {
  spec: TutorSpec;
  info: SessionInfo;
  tracker: ConceptStepTracker;
  startedAt: number;
  lastSnapshot: FsmSnapshot | null;
  masteryNodes: MasteryNode[];
  pending: Promise<void>;
  ending: Promise<SessionOutcome> | null;
}

export class ExplainerLifecycle {
  private session: ActiveSession | null = null;
  private notices: LifecycleNotice[] = [];

  constructor(private readonly deps: ExplainerLifecycleDeps) {}

  /**
   * Start, before the Plan_Compiler (Req 15.5, 15.7): `getDueConcepts(now, 50)` filtered to `study:` concept ids,
   * returned as the Weak_Concept list. A Memory_Store error gives an empty list and a non-blocking notice.
   */
  async loadWeakConcepts(): Promise<WeakConcept[]> {
    try {
      const due = await this.deps.memory.getDueConcepts(this.clock(), DUE_CONCEPTS_LIMIT);
      const out: WeakConcept[] = [];
      for (const n of due) {
        if (typeof n?.conceptId !== "string" || !n.conceptId.startsWith(CONCEPT_PREFIX)) continue;
        const parsed = WeakConceptSchema.safeParse({ conceptId: n.conceptId, nextReviewMs: n.nextReviewMs });
        if (parsed.success) out.push(parsed.data);
      }
      return out;
    } catch (e) {
      this.log("MEMORY_DUE_FAILED", { error: errorCodeOf(e) });
      this.notice("MEMORY_DUE_FAILED");
      return [];
    }
  }

  /**
   * Start, after the Plan_Compiler (Req 15.6, 15.7): `retrieveEpisodicTopK(query, 3)` with the Study_Document
   * title or first Study_Topic followed by the Plan_Entry titles. Returns the episodic part of the Turn_Request
   * memory summary (one `Earlier takeaway:` line per hit, at most 2,000 characters); empty on error, with a
   * non-blocking notice.
   */
  async loadEpisodicSummary(spec: TutorSpec, info: SessionInfo): Promise<string> {
    const query = episodicQuery(episodicSubject(info, spec.studyPlan), spec.studyPlan);
    if (query === "") return "";
    try {
      const hits = await this.deps.memory.retrieveEpisodicTopK(query, EPISODIC_K);
      const lines = hits
        .map((h) => (typeof h?.takeaway === "string" ? h.takeaway.replace(/\s+/g, " ").trim() : ""))
        .filter((t) => t !== "")
        .map((t) => `${EPISODIC_LINE_PREFIX}${t}`);
      const text = lines.join("\n");
      return text.length <= MAX_EPISODIC_SUMMARY_CHARS ? text : text.slice(0, MAX_EPISODIC_SUMMARY_CHARS);
    } catch (e) {
      this.log("MEMORY_EPISODIC_FAILED", { error: errorCodeOf(e) });
      this.notice("MEMORY_EPISODIC_FAILED");
      return "";
    }
  }

  /** Starts tracking a Session for `spec`. Call once the Tutor_Spec is compiled, before the first snapshot. */
  beginSession(spec: TutorSpec, info: SessionInfo): void {
    this.session = {
      spec,
      info: { ...info },
      tracker: new ConceptStepTracker(spec.studyPlan),
      startedAt: this.clock(),
      lastSnapshot: null,
      masteryNodes: [],
      pending: Promise.resolve(),
      ending: null,
    };
  }

  /**
   * Feeds one `fsm_snapshot`: logs it, tracks Concept_Step entries and exits, applies the stage-entry highlight
   * on entering `EXPLAIN_CONCEPT` (Req 10.5) and queues `recordMasteryOutcome` for each non-skipped step end
   * (Req 15.1-15.4). When the snapshot is in a Terminal_State with no outstanding turn (the final turn has
   * ended), finishes the Session and returns its outcome (Req 8.9); otherwise returns null. Snapshots after the
   * Session ended are ignored.
   */
  onSnapshot(snapshot: FsmSnapshot): Promise<SessionOutcome> | null {
    const s = this.session;
    if (s === null || s.ending !== null) return null;
    this.ingest(s, snapshot);
    if (terminalStateOf(snapshot) !== null && snapshot.outstanding_turn_id === null) {
      return this.finish(s, snapshot, "terminal");
    }
    return null;
  }

  /**
   * Terminal_State reached and the final turn ended (Req 8.9, 14.1, 15.8): emits `study_ended`, computes the
   * Session_Report and commits the takeaways once. Repeated calls return the same outcome.
   */
  onTerminal(finalSnapshot: FsmSnapshot): Promise<SessionOutcome> {
    const s = this.requireSession();
    if (s.ending !== null) return s.ending;
    if (terminalStateOf(finalSnapshot) === null) throw new Error("NOT_TERMINAL");
    if (s.lastSnapshot !== finalSnapshot) this.ingest(s, finalSnapshot);
    return this.finish(s, finalSnapshot, "terminal");
  }

  /**
   * End pressed before a Terminal_State (Req 16.1, Decision 3): outcomes stay recorded only for Concept_Steps
   * that already ended, and the Session_Report is marked `incomplete`.
   */
  onEarlyEnd(): Promise<SessionOutcome> {
    return this.endEarly("early_end");
  }

  /** Runtime error (Req 16.4): as `onEarlyEnd`; the host shows the Client_Shell error. */
  onRuntimeError(): Promise<SessionOutcome> {
    return this.endEarly("runtime_error");
  }

  /** Leaving the Session_Report view (Req 16.5): clears the Study_Event_Log, Learner_Selections and cards. */
  leaveReport(): void {
    this.session = null;
    this.notices = [];
    try {
      this.deps.eventLog.clear();
    } finally {
      try {
        this.deps.workspace.clear();
      } finally {
        this.deps.clearLearnerSelections?.();
      }
    }
  }

  /**
   * Purge request (Req 19.5, core-runtime Req 19.14): clears the Session data and the app-level data in
   * `localStorage`, `sessionStorage` (keys starting with `explainer-buddy`) and IndexedDB (databases whose name
   * starts with `explainer-buddy`). Storage errors are logged by code and never thrown.
   */
  async purge(): Promise<void> {
    try {
      this.leaveReport();
    } finally {
      await clearAppStorage(this.deps.storage ?? {}, this.deps.log);
    }
  }

  // ---- internals ----

  private endEarly(reason: "early_end" | "runtime_error"): Promise<SessionOutcome> {
    const s = this.requireSession();
    if (s.ending !== null) return s.ending;
    const snap: FsmSnapshot = s.lastSnapshot ?? {
      state_id: s.spec.graph.initial,
      rubric: {},
      tension: 0,
      mode: s.spec.graph.defaultMode ?? "reactive",
      outstanding_turn_id: null,
      rejected: [],
    };
    return this.finish(s, snap, reason);
  }

  private ingest(s: ActiveSession, snapshot: FsmSnapshot): void {
    const ts = this.clock();
    this.deps.eventLog.recordSnapshot(snapshot, ts);
    s.lastSnapshot = snapshot;
    const obs = s.tracker.observe(snapshot);

    for (const exit of obs.exits) {
      if (exit.bypassed) this.deps.eventLog.recordConceptStepEnter(exit.step, exit.entry.conceptKey, ts);
      this.deps.eventLog.recordConceptStepExit(
        {
          step: exit.step,
          conceptKey: exit.entry.conceptKey,
          outcome: exit.outcome,
          hintsUsed: exit.hintsUsed,
          checkTimeout: exit.checkTimeout,
        },
        ts,
      );
      if (exit.outcome !== "skipped") this.queueRecord(s, exit, ts);
    }
    if (obs.entered !== null) this.deps.eventLog.recordConceptStepEnter(obs.entered.step, obs.entered.entry.conceptKey, ts);
    if (obs.explainEntered !== null) {
      try {
        this.deps.workspace.applyStageEntryHighlight(obs.explainEntered);
      } catch {
        this.log("STAGE_HIGHLIGHT_FAILED", { step: obs.entered?.step ?? s.tracker.currentStep ?? 0 });
      }
    }
    if (obs.terminalEntered !== null) this.deps.eventLog.recordTerminal(obs.terminalEntered, ts);
  }

  /** One `recordMasteryOutcome` per non-skipped step end, serialized, retried once (Req 15.1-15.4). */
  private queueRecord(s: ActiveSession, exit: StepExit, reviewedAt: number): void {
    const outcome = exit.outcome as RatedOutcome;
    const conceptId = conceptIdFor(exit.entry.conceptKey);
    const rating = ratingForOutcome(outcome);
    const patterns = errorPatternsFor(exit.hintsUsed, exit.checkTimeout);
    s.pending = s.pending.then(async () => {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const node = await this.deps.memory.recordMasteryOutcome(conceptId, rating, reviewedAt, [...patterns]);
          if (node !== null && typeof node === "object") s.masteryNodes.push(node);
          return;
        } catch (e) {
          this.log("MEMORY_RECORD_FAILED", { step: exit.step, attempt, error: errorCodeOf(e) });
          if (attempt === 1) this.notice("MEMORY_RECORD_FAILED");
        }
      }
    });
  }

  private finish(s: ActiveSession, finalSnapshot: FsmSnapshot, reason: SessionEndReason): Promise<SessionOutcome> {
    if (s.ending !== null) return s.ending;
    s.ending = (async () => {
      await s.pending;
      const endedEarly = reason !== "terminal";
      const terminal = terminalStateOf(finalSnapshot);

      if (!endedEarly && terminal !== null) {
        const payload = studyEndedSchema.parse({ kind: "study_ended", terminalState: terminal, incomplete: false });
        try {
          await this.deps.emitWorldEvent("study_ended", payload);
        } catch {
          // The Session_Report does not depend on the event delivery.
          this.log("STUDY_ENDED_EMIT_FAILED");
        }
      }

      const report = computeSessionReport({
        finalSnapshot,
        spec: s.spec,
        eventLog: this.deps.eventLog.entries(),
        masteryNodes: s.masteryNodes,
        context: {
          ...s.info,
          durationSec: Math.max(0, Math.floor((this.clock() - s.startedAt) / 1000)),
          endedEarly,
        },
      });

      try {
        await this.deps.memory.commitSessionSummary(this.deps.sessionId(), buildTakeaways(report));
      } catch (e) {
        this.log("MEMORY_SUMMARY_FAILED", { error: errorCodeOf(e) });
        this.notice("MEMORY_SUMMARY_FAILED");
      }
      return { reason, report, notices: [...this.notices] };
    })();
    return s.ending;
  }

  private requireSession(): ActiveSession {
    if (this.session === null) throw new Error("NO_SESSION");
    return this.session;
  }

  private clock(): number {
    const t = this.deps.now();
    return Number.isFinite(t) && t > 0 ? Math.floor(t) : 0;
  }

  private notice(code: LifecycleNoticeCode): void {
    const n: LifecycleNotice = { code, message: NOTICE_MESSAGES[code] };
    this.notices.push(n);
    try {
      this.deps.notify(n);
    } catch {
      // A failing notice sink never blocks the Session.
    }
  }

  private log(code: string, fields?: Record<string, number | string | boolean>): void {
    try {
      this.deps.log?.(code, fields);
    } catch {
      // Logging never blocks the Session.
    }
  }
}

// ---- Storage purge (Req 19.5) ----

const isAppKey = (k: string | null): k is string => typeof k === "string" && k.startsWith(APP_STORAGE_PREFIX);

function clearStorage(store: StorageLike | null | undefined): number {
  if (store === null || store === undefined) return 0;
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (isAppKey(k)) keys.push(k);
  }
  for (const k of keys) store.removeItem(k);
  return keys.length;
}

function awaitRequest(req: unknown): Promise<void> {
  if (req === null || typeof req !== "object" || !("onsuccess" in req)) return Promise.resolve();
  return new Promise((resolve) => {
    const r = req as { onsuccess: unknown; onerror: unknown; onblocked?: unknown };
    r.onsuccess = () => resolve();
    r.onerror = () => resolve();
    r.onblocked = () => resolve();
  });
}

/**
 * Removes app-level keys from `localStorage` and `sessionStorage` and deletes app IndexedDB databases. Only data
 * under the `explainer-buddy` prefix is touched, so Client_Shell and other App_Plugin data stay intact.
 */
export async function clearAppStorage(handles: AppStorageHandles, log?: LifecycleLogger): Promise<void> {
  for (const [name, store] of [
    ["localStorage", handles.localStorage],
    ["sessionStorage", handles.sessionStorage],
  ] as const) {
    try {
      clearStorage(store);
    } catch {
      log?.("STORAGE_CLEAR_FAILED", { storage: name });
    }
  }
  const idb = handles.indexedDB;
  if (idb === null || idb === undefined) return;
  try {
    const names = new Set<string>([APP_STORAGE_PREFIX]);
    if (typeof idb.databases === "function") {
      for (const d of await idb.databases()) if (isAppKey(d.name ?? null)) names.add(d.name!);
    }
    await Promise.all([...names].map((n) => awaitRequest(idb.deleteDatabase(n))));
  } catch {
    log?.("STORAGE_CLEAR_FAILED", { storage: "indexedDB" });
  }
}
