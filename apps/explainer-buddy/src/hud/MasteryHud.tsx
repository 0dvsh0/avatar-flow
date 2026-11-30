// Mastery_HUD panel (Requirements 12.1, 12.3, 13.1-13.6, 20.2; design "Mastery_HUD").
// Renders synchronously from the latest `fsm_snapshot`: the model is rebuilt during the render that receives a
// new snapshot, with no debounce, timer or effect in between, so the HUD is current on the next paint (Req 12.3,
// 13.3). Normal flow only; creates no canvas and no GPU context (vram-isolation-rules).
//
// Interaction_Mode toggle (Req 12.1, 12.2): this component does not send control events itself. It calls the
// `onInteractionModeChange(mode)` prop (or `session.onInteractionModeChange`); the App_Plugin wiring (task 13.2)
// connects that callback to `src/interactionMode.ts`. The checked radio always mirrors the mode reported in the
// latest snapshot, so the HUD shows the FSM's mode, not an optimistic local value (Req 12.3).
import type { AppPanelProps, FsmSnapshot } from "@avatar-flow/core";
import { useId, useMemo, useRef, useState } from "react";
import type { InteractionMode, PlanEntry } from "../compiler/schemas.js";
import {
  buildHudModel,
  INTERACTION_MODE_TEXT,
  mergeHintsUsed,
  type HudModel,
  type HudPlanEntry,
} from "./hudModel.js";
import styles from "./MasteryHud.module.css";

const INTERACTION_MODES: readonly InteractionMode[] = ["reactive", "proactive"];

/** Optional host data read from `session` when the matching prop is absent. */
export interface MasteryHudSession {
  studyPlan?: readonly HudPlanEntry[] | null;
  tutorSpec?: { studyPlan: readonly PlanEntry[] } | null;
  remainingMs?: number | null;
  hintsUsed?: Readonly<Record<string, number>> | null;
  onInteractionModeChange?: ((mode: InteractionMode) => void) | null;
}

export interface MasteryHudProps extends Partial<AppPanelProps<FsmSnapshot | null, unknown>> {
  studyPlan?: readonly HudPlanEntry[] | null;
  remainingMs?: number | null;
  hintsUsed?: Readonly<Record<string, number>> | null;
  onInteractionModeChange?: ((mode: InteractionMode) => void) | null;
  defaultCollapsed?: boolean;
}

export interface MasteryHudBodyProps {
  model: HudModel;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onInteractionModeChange?: ((mode: InteractionMode) => void) | null;
  /** Base for element ids (`aria-controls`, radio group name). */
  idBase: string;
}

const cx = (...names: (string | undefined | false)[]): string => names.filter(Boolean).join(" ");

/** Hook-free markup of the HUD: a pure function of its props. */
export function MasteryHudBody({
  model,
  collapsed,
  onToggleCollapsed,
  onInteractionModeChange,
  idBase,
}: MasteryHudBodyProps) {
  const bodyId = `${idBase}-body`;
  const canChangeMode = typeof onInteractionModeChange === "function";
  return (
    <section
      className={styles.root}
      aria-label="Mastery progress"
      data-collapsed={collapsed ? "true" : "false"}
    >
      <div className={styles.header}>
        <span className={styles.stat}>
          <span className={styles.key}>Stage</span>{" "}
          <span data-testid="mh-stage" data-stage={model.stage ?? "none"}>
            {model.stageText}
          </span>
        </span>
        <span className={styles.stat}>
          <span className={styles.key}>Time left</span>{" "}
          <span data-testid="mh-remaining">{model.remainingText}</span>
        </span>
        <button
          type="button"
          className={styles.collapseToggle}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={onToggleCollapsed}
        >
          {collapsed ? "Show progress" : "Hide progress"}
        </button>
      </div>
      {collapsed ? null : (
        <div className={styles.body} id={bodyId}>
          <div className={styles.meta}>
            <span className={styles.stat}>
              <span className={styles.key}>Concept</span>{" "}
              <span data-testid="mh-current-title">{model.currentTitleText}</span>
            </span>
            <span className={styles.stat}>
              <span className={styles.key}>Verified</span>{" "}
              <span data-testid="mh-verified">
                {model.verifiedCount} of {model.totalCount}
              </span>
            </span>
          </div>

          <fieldset className={styles.mode} data-testid="mh-mode" data-mode={model.interactionMode}>
            <legend className={styles.key}>Interaction mode: {model.interactionModeText}</legend>
            {INTERACTION_MODES.map((mode) => (
              <label key={mode} className={styles.modeOption}>
                <input
                  type="radio"
                  name={`${idBase}-interaction-mode`}
                  value={mode}
                  checked={model.interactionMode === mode}
                  disabled={!canChangeMode}
                  onChange={() => {
                    if (mode !== model.interactionMode) onInteractionModeChange?.(mode);
                  }}
                />{" "}
                {INTERACTION_MODE_TEXT[mode]}
              </label>
            ))}
          </fieldset>

          <ol className={styles.entries} aria-label="Study plan">
            {model.entries.map((e) => (
              <li
                key={e.conceptKey}
                className={cx(styles.entry, e.position === "current" && styles.current)}
                data-concept={e.conceptKey}
                data-status={e.status}
                data-position={e.position}
                aria-current={e.position === "current" ? "step" : undefined}
              >
                <span className={styles.glyph} aria-hidden="true">
                  {e.glyph}
                </span>
                <span className={styles.title}>{e.title}</span>
                <span className={styles.origin}>{e.originText}</span>
                <span className={cx(styles.status, styles[`status-${e.status}`])}>{e.statusText}</span>
                <span className={styles.hints}>{e.hintsText}</span>
                <span className={cx(styles.outcome, e.outcome !== null && styles[`outcome-${e.outcome}`])}>
                  {e.outcomeText}
                </span>
              </li>
            ))}
          </ol>

          {model.rejected.length > 0 ? (
            <ul className={styles.rejected} aria-label="Rejected rubric updates" data-testid="mh-rejected">
              {model.rejected.map((r, i) => (
                <li key={i} className={styles.reject} data-code={r.code}>
                  Rejected: <code>{r.code}</code>
                  {r.nodeId !== null ? (
                    <>
                      {" "}
                      (node <code>{r.nodeId}</code>
                      {r.nodeTitle !== null ? `, ${r.nodeTitle}` : ""})
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** Stateful wrapper: owns only the collapsed flag (Req 13.6). */
export function MasteryHudView({
  model,
  defaultCollapsed = false,
  onInteractionModeChange,
}: {
  model: HudModel;
  defaultCollapsed?: boolean;
  onInteractionModeChange?: ((mode: InteractionMode) => void) | null;
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const idBase = `mh${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  return (
    <MasteryHudBody
      model={model}
      collapsed={collapsed}
      onToggleCollapsed={() => setCollapsed((c) => !c)}
      onInteractionModeChange={onInteractionModeChange}
      idBase={idBase}
    />
  );
}

function sessionOf(session: unknown): MasteryHudSession {
  return typeof session === "object" && session !== null ? (session as MasteryHudSession) : {};
}

/**
 * App_Plugin `Hud` component. Props win over `session` fields. When no `hintsUsed` map is supplied, the
 * component accumulates one from the snapshots it receives (`mergeHintsUsed`), so hint counts of finished
 * Concept_Steps survive once the FSM moves on.
 */
export function MasteryHud(props: MasteryHudProps) {
  const session = sessionOf(props.session);
  const plan = props.studyPlan ?? session.studyPlan ?? session.tutorSpec?.studyPlan ?? null;
  const remainingMs = props.remainingMs ?? session.remainingMs ?? null;
  const onInteractionModeChange = props.onInteractionModeChange ?? session.onInteractionModeChange ?? null;
  const snapshot = props.snapshot ?? null;

  const supplied = props.hintsUsed ?? session.hintsUsed ?? null;
  const acc = useRef<{ plan: typeof plan; map: Readonly<Record<string, number>> }>({ plan, map: {} });
  if (acc.current.plan !== plan) acc.current = { plan, map: {} };
  if (supplied === null && snapshot !== null && plan !== null) {
    acc.current.map = mergeHintsUsed(acc.current.map, plan, snapshot.state_id);
  }
  const hintsUsed = supplied ?? acc.current.map;

  const model = useMemo(
    () => buildHudModel(snapshot, plan, { remainingMs, hintsUsed }),
    [snapshot, plan, remainingMs, hintsUsed],
  );
  return (
    <MasteryHudView
      model={model}
      defaultCollapsed={props.defaultCollapsed ?? false}
      onInteractionModeChange={onInteractionModeChange}
    />
  );
}
