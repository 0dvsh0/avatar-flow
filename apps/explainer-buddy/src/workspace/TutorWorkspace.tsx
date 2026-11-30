// Tutor_Workspace panel (Requirements 9.1, 9.11, 10.7, 10.10, 11.2, 20.3, 20.5; design "Tutor_Workspace").
//
// The App_Plugin `Workspace` component. The Client_Shell mounts it in its own `workspace` grid cell
// (`client/src/ui/ShellLayout.tsx`), beside the avatar `<video>`; this panel stays in normal flow and uses no
// fixed, absolute or sticky positioning, so it never covers the avatar `<video>`, the Connection_State display
// or the Mastery_HUD (Req 9.11). The only absolutely positioned boxes are the Highlight_Overlay and
// Figure_Region buttons inside the Document_Viewer page container.
//
// - Source_Mode `pdf`: the Document_Viewer, the Card_Panel and the timer (Req 9.1).
// - Source_Mode `screen`: the screen share status with a restart control (Req 11.6, 11.7), a local preview of
//   the captured MediaStream in a muted `<video>` (the screen gate owns the stream; this panel only shows it),
//   the Card_Panel and the timer (Req 11.2).
// - Card_Panel titles and bodies are React text children, never markup (Req 10.7).
// - One polite ARIA live region announces Tutor_Stage changes, Plan_Entry changes and new cards; the text comes
//   from the pure `nextAnnouncement` helper (Req 20.5).
//
// No canvas of its own and no WebGL, WebGL2 or WebGPU context (vram-isolation-rules). `TutorWorkspaceBody` is the
// hook-free markup, a pure function of its props, so tests can walk the element tree without react-dom.
import type { AppPanelProps, FsmSnapshot } from "@avatar-flow/core";
import { useCallback, useId, useRef, useSyncExternalStore, type Ref } from "react";
import type { PlanEntry, SourceMode } from "../compiler/schemas.js";
import type { ExtractedDocument } from "../extraction/types.js";
import {
  SCREEN_DENIED_MESSAGE,
  SCREEN_STOPPED_MESSAGE,
  type ScreenGlue,
  type ScreenShareView,
} from "../screen/screenGlue.js";
import { DocumentViewer } from "../viewer/DocumentViewer.js";
import type { ViewerWorldEvent } from "../viewer/selection.js";
import type { LearnerSelection } from "../viewer/viewerControls.js";
import { INITIAL_ANNOUNCEMENT, nextAnnouncement, type AnnouncementPlanEntry } from "./announcements.js";
import type { PanelCard } from "./cardPanel.js";
import { workspaceStore, type ExplainerWorkspaceSnapshot, type ExplainerWorkspaceStore } from "./store.js";
import styles from "./TutorWorkspace.module.css";

/** The screen glue surface the workspace uses (`createScreenGlue` satisfies it). */
export type ScreenGlueLike = Pick<ScreenGlue, "getSnapshot" | "subscribe" | "restart" | "stop">;

/** Explainer-specific data; each field is read from the props first, then from `session`. */
export interface TutorWorkspaceData {
  sourceMode?: SourceMode | null;
  /** Extracted_Document of the Study_Document (Source_Mode `pdf`). */
  doc?: ExtractedDocument | null;
  /** Study_Document bytes, in memory only (Req 2.15). */
  bytes?: Uint8Array | null;
  studyPlan?: readonly AnnouncementPlanEntry[] | null;
  tutorSpec?: { studyPlan: readonly PlanEntry[] } | null;
  /** Live screen share glue (Source_Mode `screen`). */
  screenGlue?: ScreenGlueLike | null;
  /** The MediaStream captured by the screen gate, shown as the local preview. */
  previewStream?: MediaStream | null;
}

/** Optional host data read from `session` when the matching prop is absent. */
export type TutorWorkspaceSession = TutorWorkspaceData;

export interface TutorWorkspaceProps extends Partial<AppPanelProps<FsmSnapshot | null, unknown>>, TutorWorkspaceData {
  /** Workspace store; defaults to the module-level `workspaceStore` shared with the plugin handlers. */
  store?: ExplainerWorkspaceStore;
}

export type TutorWorkspaceView = Pick<
  ExplainerWorkspaceSnapshot,
  "highlights" | "currentHighlight" | "scrollTarget" | "cards" | "timer"
>;

export interface TutorWorkspaceBodyProps {
  sourceMode: SourceMode;
  doc: ExtractedDocument | null;
  bytes: Uint8Array | null;
  send: (event: ViewerWorldEvent) => void;
  workspace: TutorWorkspaceView;
  onSelection?: ((selection: LearnerSelection) => void) | null;
  /** Screen share view; null when no screen glue is wired. */
  screen: ScreenShareView | null;
  onRestartScreen?: (() => void) | null;
  onStopScreen?: (() => void) | null;
  previewStream: MediaStream | null;
  previewRef?: Ref<HTMLVideoElement>;
  /** Live region text from `nextAnnouncement`. */
  announcement: string;
  /** Base for element ids. */
  idBase: string;
}

/** Timer text before the first `TICK_TIMER`. */
export const NO_TIMER_TEXT = "--:--";

/** Status line of the screen share for a view (null when no screen glue is wired). */
export function screenStatusText(view: ScreenShareView | null): string {
  switch (view?.status ?? "idle") {
    case "idle":
      return "Screen sharing has not started.";
    case "starting":
      return "Waiting for screen share permission.";
    case "sharing":
      return "Sharing your screen.";
    case "denied":
      return view?.message ?? SCREEN_DENIED_MESSAGE;
    case "stopped":
      return view?.message ?? SCREEN_STOPPED_MESSAGE;
  }
}

const cx = (...names: (string | undefined | false)[]): string => names.filter(Boolean).join(" ");

function pdfPane(p: TutorWorkspaceBodyProps) {
  return (
    <div className={styles.viewer} data-testid="tw-pdf">
      {p.doc !== null ? (
        <DocumentViewer
          doc={p.doc}
          bytes={p.bytes}
          send={p.send}
          highlights={p.workspace.highlights}
          highlight={p.workspace.currentHighlight}
          scrollTarget={p.workspace.scrollTarget}
          {...(p.onSelection ? { onSelection: p.onSelection } : {})}
        />
      ) : (
        <p className={styles.notice}>No study document is loaded.</p>
      )}
    </div>
  );
}

function screenPane(p: TutorWorkspaceBodyProps) {
  const status = p.screen?.status ?? "idle";
  const problem = status === "denied" || status === "stopped";
  const showPreview = p.previewStream !== null && (p.screen === null || status === "sharing");
  return (
    <section className={styles.screen} aria-label="Screen share" data-testid="tw-screen">
      <p
        className={cx(styles.screenStatus, problem && styles.error)}
        role="status"
        data-testid="tw-screen-status"
        data-status={status}
      >
        {screenStatusText(p.screen)}
      </p>
      <div className={styles.controls}>
        {p.screen?.canRestart === true && p.onRestartScreen ? (
          <button type="button" onClick={p.onRestartScreen}>
            Restart screen share
          </button>
        ) : null}
        {status === "sharing" && p.onStopScreen ? (
          <button type="button" onClick={p.onStopScreen}>
            Stop screen share
          </button>
        ) : null}
      </div>
      {showPreview ? (
        <video
          ref={p.previewRef}
          className={styles.preview}
          muted
          playsInline
          autoPlay
          aria-label="Preview of your shared screen"
          data-testid="tw-preview"
        />
      ) : (
        <p className={styles.notice}>No screen preview.</p>
      )}
    </section>
  );
}

function cardPanel(cards: readonly PanelCard[], headingId: string) {
  return (
    <section className={styles.cards} aria-labelledby={headingId} data-testid="tw-cards">
      <h2 className={styles.heading} id={headingId}>
        Cards
      </h2>
      {cards.length === 0 ? (
        <p className={styles.notice}>No cards yet.</p>
      ) : (
        <ol className={styles.cardList} aria-label="Cards, newest first">
          {cards.map((c) => (
            <li key={c.id} className={styles.card} data-card-id={c.id}>
              <h3 className={styles.cardTitle}>{c.title}</h3>
              <p className={styles.cardBody}>{c.body}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Hook-free markup of the Tutor_Workspace: a pure function of its props. */
export function TutorWorkspaceBody(p: TutorWorkspaceBodyProps) {
  const timerLabelId = `${p.idBase}-timer-label`;
  return (
    <section className={styles.root} aria-label="Tutor workspace" data-source-mode={p.sourceMode}>
      <div className={styles.bar}>
        <span className={styles.key} id={timerLabelId}>
          Time left
        </span>
        <span className={styles.timer} role="timer" aria-labelledby={timerLabelId} data-testid="tw-timer">
          {p.workspace.timer?.text ?? NO_TIMER_TEXT}
        </span>
        <div className={styles.liveRegion} aria-live="polite" aria-atomic="true" data-testid="tw-live">
          {p.announcement}
        </div>
      </div>
      {p.sourceMode === "pdf" ? pdfPane(p) : screenPane(p)}
      {cardPanel(p.workspace.cards, `${p.idBase}-cards-heading`)}
    </section>
  );
}

function sessionOf(session: unknown): TutorWorkspaceSession {
  return typeof session === "object" && session !== null ? (session as TutorWorkspaceSession) : {};
}

const noop = (): void => undefined;
const noSubscribe = (): (() => void) => noop;
const noScreen = (): null => null;

/**
 * App_Plugin `Workspace` component. Props win over `session` fields. Learner_Selections from the
 * Document_Viewer go to `store.setLatestSelection`, so the `HIGHLIGHT_BBOX` handler can match them (Req 10.1).
 */
export function TutorWorkspace(props: TutorWorkspaceProps) {
  const session = sessionOf(props.session);
  const store = props.store ?? workspaceStore;
  const ws = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const sourceMode = props.sourceMode ?? session.sourceMode ?? "pdf";
  const doc = props.doc ?? session.doc ?? null;
  const bytes = props.bytes ?? session.bytes ?? null;
  const plan =
    props.studyPlan ??
    session.studyPlan ??
    props.tutorSpec?.studyPlan ??
    session.tutorSpec?.studyPlan ??
    null;
  const glue = props.screenGlue ?? session.screenGlue ?? null;
  const previewStream = props.previewStream ?? session.previewStream ?? null;
  const send: (event: ViewerWorldEvent) => void = props.send ?? noop;

  const subscribeScreen = useCallback((l: () => void) => (glue ? glue.subscribe(l) : noop), [glue]);
  const getScreen = useCallback(() => (glue ? glue.getSnapshot() : noScreen()), [glue]);
  const screen = useSyncExternalStore(glue ? subscribeScreen : noSubscribe, getScreen, getScreen);

  const onSelection = useCallback((s: LearnerSelection) => store.setLatestSelection(s), [store]);
  const onRestartScreen = useCallback(() => void glue?.restart(), [glue]);
  const onStopScreen = useCallback(() => glue?.stop(), [glue]);

  // Local preview: attach the gate's stream to the muted <video>. The stream is not stopped here.
  const previewEl = useRef<HTMLVideoElement | null>(null);
  const previewRef = useCallback(
    (el: HTMLVideoElement | null) => {
      if (previewEl.current !== null && previewEl.current !== el) previewEl.current.srcObject = null;
      previewEl.current = el;
      if (el !== null && el.srcObject !== previewStream) el.srcObject = previewStream;
    },
    [previewStream],
  );

  // Recomputed during the render that receives a new snapshot or card; unchanged inputs keep the same text.
  const announcement = useRef(INITIAL_ANNOUNCEMENT);
  announcement.current = nextAnnouncement(announcement.current, {
    stateId: props.snapshot?.state_id ?? null,
    plan,
    cards: ws.cards,
  });

  const idBase = `tw${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;

  return (
    <TutorWorkspaceBody
      sourceMode={sourceMode}
      doc={doc}
      bytes={bytes}
      send={send}
      workspace={ws}
      onSelection={onSelection}
      screen={screen}
      onRestartScreen={glue ? onRestartScreen : null}
      onStopScreen={glue ? onStopScreen : null}
      previewStream={previewStream}
      previewRef={previewRef}
      announcement={announcement.current.text}
      idBase={idBase}
    />
  );
}
